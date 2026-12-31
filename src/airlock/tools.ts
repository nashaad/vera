import { basename, posix } from "node:path";

import { secretFileRefusal } from "../secret-files.ts";
import { applyTextEdits, parseEditInput } from "../tools/edit.ts";
import {
    formatReadPage,
    optionalInteger,
    READ_MAX_LINES,
    requiredString,
    utf8Refusal,
    writeResultSummary,
} from "../tools/files.ts";
import { grepRequiredString, ripgrepArgs, runRipgrep } from "../tools/grep.ts";
import {
    assertGlobStaysInside,
    formatEntries,
    parseListMaxResults,
    parseListOffset,
} from "../tools/list.ts";
import type { ToolRuntime } from "../tools/runtime.ts";
import type {
    RegisteredTool,
    ToolExecutionResult,
    ToolOutput,
    ToolPlacement,
} from "../tools/types.ts";
import { skillFileRefusal } from "../skills/file-check.ts";
import { SKILL_FILENAME } from "../skills/package.ts";
import { GUEST_WORKSPACE, outsideAirlockMessage, type AirlockPathMap } from "./paths.ts";
import { vmArgvPrefix, vmRun, type AirlockExecTarget, type VmRunResult } from "./vm-exec.ts";

/** What a session in Airlock hands its tools. */
export interface AirlockToolContext extends AirlockExecTarget {
    /** Boots the VM if needed; throws when Airlock cannot run. */
    ready(): Promise<void>;
    /** The path map for the workspace and current lends. */
    paths(): AirlockPathMap;
    /** Env values passed to commands: only the keys the person named. */
    passEnv(): Readonly<Record<string, string>>;
}

type AirlockExecutor = (
    input: Readonly<Record<string, unknown>>,
    runtime: ToolRuntime,
    airlock: AirlockToolContext,
    signal: AbortSignal,
) => Promise<ToolExecutionResult>;

const READ_LIMIT_BYTES = 16 * 1024 * 1024;
const LIST_SCAN_LIMIT = 200_000;
const DOWNLOAD_LIMIT_BYTES = 200 * 1024 * 1024;
const FETCH_LIMIT_BYTES = 32 * 1024 * 1024;
const FETCH_MARKER = "\nAIRLOCK-HTTP ";

/** The placement of a tool, `host` when it declares none. */
export function toolPlacement(tool: RegisteredTool): ToolPlacement {
    return tool.placement ?? "host";
}

/** The refusal for a tool Airlock does not run. */
export function airlockRefusal(name: string, placement: ToolPlacement): string {
    const why = placement === "host_approval"
        ? "it runs on the host and needs the person's approval"
        : "it runs on the host, outside the VM";
    return `Airlock refused ${name}: ${why}. In Airlock only tools that run inside the VM are available. `
        + "If the task needs it, stop and tell the person.";
}

function guestPath(airlock: AirlockToolContext, requested: string): string {
    const guest = airlock.paths().toGuest(requested);
    if (guest === undefined) throw new Error(outsideAirlockMessage(requested));
    return guest;
}

/** The host path to show and key snapshots by, falling back to the guest path. */
function hostPath(airlock: AirlockToolContext, guest: string): string {
    return airlock.paths().toHost(guest) ?? guest;
}

/** argv that runs a shell command inside the VM, passing the named env keys. */
export function vmShellArgv(airlock: AirlockToolContext, command: string, cwd = GUEST_WORKSPACE): string[] {
    const pass = Object.keys(airlock.passEnv()).flatMap((key) => ["--pass", key]);
    return [airlock.binary, "exec", "--config", airlock.configPath, "--cwd", cwd, ...pass, "--", command];
}

/** Turns a failed file command's stderr into the message the host tools give. */
function vmFailure(result: VmRunResult, requested: string): Error {
    const stderr = result.stderr.trim();
    if (/No such file|cannot access/i.test(stderr)) return new Error(`Path not found: ${requested}.`);
    if (/Read-only file system|Permission denied|Operation not permitted/i.test(stderr)) {
        return new Error(`${requested} is read-only in Airlock (${stderr.split("\n").pop()}).`);
    }
    return new Error(stderr || `Airlock command failed (exit ${result.code}) for ${requested}`);
}

// Prints the resolved path, then for a file its size and at most MAX bytes.
// `realpath -m` resolves links on the way to a file that does not exist yet.
const READ_SCRIPT = 'p=$(realpath -m -- "$1") && printf "%s\\n" "$p" && [ -f "$p" ] || { echo "$1: No such file" >&2; exit 2; }; '
    + 'printf "%s\\n" "$(stat -c %s -- "$p")" && head -c "$2" -- "$p"';

/** The refusal for a Vera home's secret file; `resolved` has no links left in it. */
function secretRefusal(airlock: AirlockToolContext, resolved: string, requested: string): string | undefined {
    return secretFileRefusal(hostPath(airlock, resolved), requested);
}

interface GuestFile {
    readonly exists: boolean;
    readonly resolved: string;
    readonly size: number;
    readonly bytes: Buffer;
}

async function readGuestFile(airlock: AirlockToolContext, guest: string, requested: string, signal: AbortSignal): Promise<GuestFile> {
    const result = await vmRun(airlock, ["sh", "-c", READ_SCRIPT, "sh", guest, String(READ_LIMIT_BYTES)], { signal });
    const missing = result.code === 2 && /No such file/.test(result.stderr);
    if (result.code !== 0 && !missing) throw vmFailure(result, requested);
    const first = result.stdout.indexOf(10);
    const resolved = first < 0 ? guest : result.stdout.subarray(0, first).toString("utf8");
    const refusal = secretRefusal(airlock, resolved, requested);
    if (refusal !== undefined) throw new Error(refusal);
    if (missing) return { exists: false, resolved, size: 0, bytes: Buffer.alloc(0) };
    const second = result.stdout.indexOf(10, first + 1);
    return {
        exists: true,
        resolved,
        size: Number(result.stdout.subarray(first + 1, second).toString("utf8")),
        bytes: result.stdout.subarray(second + 1),
    };
}

// Creates missing parent folders, prints the ones it made, then writes stdin.
const WRITE_SCRIPT = 'd=$(dirname -- "$1"); x=$d; while [ ! -e "$x" ]; do printf "%s\\n" "$x"; x=$(dirname -- "$x"); done; '
    + 'mkdir -p -- "$d" && cat > "$1"';

async function writeGuestFile(airlock: AirlockToolContext, guest: string, content: string, requested: string, signal: AbortSignal): Promise<string[]> {
    const result = await vmRun(airlock, ["sh", "-c", WRITE_SCRIPT, "sh", guest], { stdin: content, signal });
    if (result.code !== 0) throw vmFailure(result, requested);
    return result.stdout.toString("utf8").split("\n").filter((line) => line.length > 0).reverse();
}

const read: AirlockExecutor = async (input, runtime, airlock, signal) => {
    const path = requiredString(input, "path", "read");
    const offset = optionalInteger(input, "offset", 1) ?? 1;
    const limit = Math.min(optionalInteger(input, "limit", 1) ?? READ_MAX_LINES, READ_MAX_LINES);
    const file = await readGuestFile(airlock, guestPath(airlock, path), path, signal);
    if (!file.exists) throw new Error(`Path not found: ${path}.`);
    const host = hostPath(airlock, file.resolved);
    if (basename(file.resolved) === SKILL_FILENAME) {
        const refusal = await (runtime.checkSkillFile ?? skillFileRefusal)({
            repoRoot: runtime.workspace,
            path: host,
            allowedSkills: runtime.allowedSkills,
            isSubagent: runtime.isSubagent,
            userInvokedSkill: runtime.userInvokedSkill,
        });
        if (refusal !== undefined) return { kind: "output", output: refusal, isError: true };
    }
    const binary = utf8Refusal(file.bytes, path, file.size);
    if (binary !== undefined) return { kind: "output", output: binary, isError: true };
    if (file.size > READ_LIMIT_BYTES) {
        return {
            kind: "output",
            output: `${path} is ${file.size.toLocaleString()} bytes, more than the read tool takes in Airlock. `
                + "Read part of it through bash (for example `sed -n` or `head`).",
            isError: true,
        };
    }
    const text = file.bytes.toString("utf8");
    const page = formatReadPage(text, path, offset, limit);
    if (page.reachesEnd) runtime.recordFileSnapshot(host, text);
    return { kind: "output", output: page.output, isError: page.isError };
};

async function readGuestText(
    airlock: AirlockToolContext,
    guest: string,
    requested: string,
    signal: AbortSignal,
): Promise<{ readonly exists: boolean; readonly text: string; readonly resolved: string }> {
    const file = await readGuestFile(airlock, guest, requested, signal);
    if (file.size > READ_LIMIT_BYTES) throw new Error(`${requested} is too large to edit with this tool.`);
    return { exists: file.exists, text: file.bytes.toString("utf8"), resolved: file.resolved };
}

const write: AirlockExecutor = async (input, runtime, airlock, signal) => {
    const path = requiredString(input, "path", "write");
    const content = requiredString(input, "content", "write");
    const guest = guestPath(airlock, path);
    return runtime.enqueueFileMutation(async () => {
        const before = await readGuestText(airlock, guest, path, signal);
        const host = hostPath(airlock, before.resolved);
        if (before.exists) {
            if (!runtime.hasFileSnapshot(host)) {
                runtime.assertFreshFileSnapshot(host, "", path, "replacing");
            }
            runtime.assertFreshFileSnapshot(host, before.text, path, "replacing");
            await runtime.stashPreimage(host, before.text);
        }
        const created = (await writeGuestFile(airlock, before.resolved, content, path, signal))
            .map((folder) => posix.relative(GUEST_WORKSPACE, folder) || folder);
        runtime.recordFileSnapshot(host, content);
        const { fileChangePresentation } = await import("../tools/diff-presentation.ts");
        return {
            kind: "output",
            output: writeResultSummary(path, content, Buffer.byteLength(content), before.exists, before.text, created),
            isError: false,
            presentation: fileChangePresentation(path, host, before.text, content, runtime),
        };
    });
};

const edit: AirlockExecutor = async (input, runtime, airlock, signal) => {
    const { path, edits } = parseEditInput(input);
    const guest = guestPath(airlock, path);
    return runtime.enqueueFileMutation(async () => {
        const before = await readGuestText(airlock, guest, path, signal);
        if (!before.exists) throw new Error(`Path not found: ${path}.`);
        const host = hostPath(airlock, before.resolved);
        runtime.assertFreshFileSnapshot(host, before.text, path);
        await runtime.stashPreimage(host, before.text);
        const edited = applyTextEdits(before.text, edits, path);
        await writeGuestFile(airlock, before.resolved, edited, path, signal);
        runtime.recordFileSnapshot(host, edited);
        const { fileChangePresentation } = await import("../tools/diff-presentation.ts");
        return {
            kind: "output",
            output: `Applied ${edits.length} edit${edits.length === 1 ? "" : "s"} to ${path}`,
            isError: false,
            presentation: fileChangePresentation(path, host, before.text, edited, runtime),
        };
    });
};

const grep: AirlockExecutor = async (input, _runtime, airlock, signal) => {
    const pattern = grepRequiredString(input, "pattern");
    const requested = typeof input.path === "string" && input.path.length > 0 ? input.path : ".";
    const resolved = await resolveGuestPath(airlock, guestPath(airlock, requested), requested, signal);
    const refusal = secretRefusal(airlock, resolved, requested);
    if (refusal !== undefined) return { kind: "output", output: refusal, isError: true };
    // Exclusions come from the host path: the guest path hides which folders are Vera homes.
    const { args, maxResults, offset, anchored } = ripgrepArgs(input, pattern, resolved, [], hostPath(airlock, resolved));
    const cwd = anchored ? resolved : undefined;
    return runRipgrep(args, maxResults, offset, signal, undefined, undefined, vmArgvPrefix(airlock, cwd));
};

async function resolveGuestPath(airlock: AirlockToolContext, guest: string, requested: string, signal: AbortSignal): Promise<string> {
    const result = await vmRun(airlock, ["realpath", "-m", "--", guest], { signal });
    if (result.code !== 0) throw vmFailure(result, requested);
    return result.stdout.toString("utf8").replace(/\n$/, "");
}

const list: AirlockExecutor = async (input, _runtime, airlock, signal) => {
    signal.throwIfAborted();
    const requested = typeof input.path === "string" && input.path.length > 0 ? input.path : ".";
    const guest = guestPath(airlock, requested);
    const recursive = input.recursive === true;
    const hidden = input.hidden === true;
    const globValue = input.glob;
    if (globValue !== undefined && typeof globValue !== "string") {
        throw new Error("list tool glob must be a string");
    }
    if (globValue !== undefined) assertGlobStaysInside(globValue);
    const maxResults = parseListMaxResults(input.max_results);
    const offset = parseListOffset(input.offset);
    const pattern = `${recursive ? "**/" : ""}${globValue ?? "*"}`;
    const descends = recursive || pattern.includes("/") || pattern.includes("**");

    // find prints paths relative to the listed folder; the glob filters them
    // here, as the host list tool does, and hidden entries are dropped unless
    // asked for.
    const command = [
        "find", guest, "-mindepth", "1",
        ...(descends ? [] : ["-maxdepth", "1"]),
        ...(hidden ? [] : ["(", "-name", ".*", "-prune", ")", "-o"]),
        "-printf", "%P\\n",
    ];
    const process = Bun.spawn([...vmArgvPrefix(airlock), ...command], { stdout: "pipe", stderr: "pipe" });
    const onAbort = (): void => { try { process.kill(); } catch {} };
    signal.addEventListener("abort", onAbort, { once: true });
    let text: string;
    try {
        text = await new Response(process.stdout).text();
        const code = await process.exited;
        if (code !== 0 && text.length === 0) {
            const stderr = await new Response(process.stderr).text();
            if (/No such file/.test(stderr)) throw new Error(`Path not found: ${requested}.`);
            throw new Error(stderr.trim() || `list failed in Airlock (exit ${code})`);
        }
    } finally {
        signal.removeEventListener("abort", onAbort);
    }
    if (signal.aborted) return { kind: "output", output: "Listing stopped.", isError: true };
    const glob = new Bun.Glob(pattern);
    const base = hostPath(airlock, guest);
    const entries = text.split("\n")
        .slice(0, LIST_SCAN_LIMIT)
        .filter((rel) => rel.length > 0 && glob.match(rel))
        .map((rel) => `${base}/${rel}`)
        .sort();
    return { kind: "output", output: formatEntries(entries, maxResults, offset), isError: false };
};

const webFetch: AirlockExecutor = async (input, _runtime, airlock, signal) => {
    if (typeof input.url !== "string" || input.url.trim().length === 0) {
        throw new Error("web_fetch requires a non-empty url");
    }
    const { fetchReadablePage } = await import("../tools/web-fetch.ts");
    // The request leaves from the VM through the egress proxy, which owns the
    // allowlist and refuses private addresses. Vera keeps its own checks on
    // the URL and parses the body here.
    const output = await fetchReadablePage(
        input.url.trim(),
        signal,
        (url, init) => guestFetch(airlock, url, init),
        async () => [{ address: "1.1.1.1", family: 4 }],
    );
    return { kind: "output", output, isError: false };
};

/** One GET from inside the VM with curl, through the egress proxy. */
async function guestFetch(
    airlock: AirlockToolContext,
    url: string | URL | Request,
    init?: RequestInit,
): Promise<Response> {
    const headers: string[] = [];
    new Headers(init?.headers).forEach((value, key) => { headers.push("-H", `${key}: ${value}`); });
    // The status and headers go to stderr after a marker, so stdout is only the body.
    const result = await vmRun(airlock, [
        "curl", "-sS", "--proto", "=http,https", "-m", "60", "--max-filesize", String(FETCH_LIMIT_BYTES),
        "-w", `%{stderr}${FETCH_MARKER}%{http_code} %{header_json}`, ...headers,
        String(url instanceof Request ? url.url : url),
    ], { ...(init?.signal ? { signal: init.signal } : {}) });
    const at = result.stderr.lastIndexOf(FETCH_MARKER);
    const tail = at < 0 ? "" : result.stderr.slice(at + FETCH_MARKER.length);
    const space = tail.indexOf(" ");
    const status = Number(tail.slice(0, space));
    if (result.code !== 0 || !(status >= 100)) {
        const why = (at < 0 ? result.stderr : result.stderr.slice(0, at)).trim();
        throw new Error(`web_fetch through Airlock failed: ${why || `curl exit ${result.code}`}`);
    }
    const responseHeaders = new Headers();
    for (const [key, values] of Object.entries(JSON.parse(tail.slice(space + 1)) as Record<string, string[]>)) {
        for (const value of values) responseHeaders.append(key, value);
    }
    const body = [101, 204, 205, 304].includes(status) ? null : new Uint8Array(result.stdout);
    return new Response(body, { status, headers: responseHeaders });
}

const webDownload: AirlockExecutor = async (input, _runtime, airlock, signal) => {
    if (typeof input.url !== "string" || input.url.trim().length === 0) {
        throw new Error("web_download requires a non-empty url");
    }
    const url = new URL(input.url.trim());
    if (url.protocol !== "http:" && url.protocol !== "https:") {
        throw new Error("web_download takes an http or https URL");
    }
    // Downloads land in the workspace, inside the VM; the host's Downloads
    // folder is outside Airlock.
    const script = [
        "set -eu",
        "mkdir -p downloads",
        "name=$(basename \"${URL%%[?#]*}\")",
        "case \"$name\" in ''|.*|*/*) name=download ;; esac",
        "target=\"downloads/$name\"; i=1",
        "while [ -e \"$target\" ]; do target=\"downloads/${name%.*} ($i).${name##*.}\"; i=$((i+1)); done",
        `curl -fsSL --proto '=http,https' --max-redirs 5 --max-filesize ${DOWNLOAD_LIMIT_BYTES} -o "$target" "$URL"`,
        "printf '%s %s' \"$(stat -c %s \"$target\")\" \"$target\"",
    ].join("\n");
    const result = await vmRun(airlock, ["bash", "-c", script], { env: { URL: url.href }, timeoutMs: 120_000, signal });
    if (result.code !== 0) {
        return {
            kind: "output",
            output: `web_download failed in Airlock: ${result.stderr.trim() || `exit ${result.code}`}`,
            isError: true,
        };
    }
    const [bytes, ...rest] = result.stdout.toString("utf8").split(" ");
    const saved = hostPath(airlock, posix.join(GUEST_WORKSPACE, rest.join(" ")));
    return { kind: "output", output: `Saved ${bytes} bytes to ${saved}`, isError: false };
};

const bash: AirlockExecutor = async (input, runtime, airlock, signal) => {
    const command = input.command;
    if (typeof command !== "string") throw new Error("bash tool requires a string command");
    const { runBashArgv, parseYieldAfter } = await import("../tools/bash.ts");
    return runBashArgv(
        command,
        vmShellArgv(airlock, command),
        runtime,
        airlock.passEnv(),
        parseYieldAfter(input.yield_after),
        signal,
    );
};

/** VM versions of the built-in tools that touch files, commands or the web. */
export const AIRLOCK_EXECUTORS: ReadonlyMap<string, AirlockExecutor> = new Map([
    ["bash", bash],
    ["read", read],
    ["write", write],
    ["edit", edit],
    ["grep", grep],
    ["list", list],
    ["web_fetch", webFetch],
    ["web_download", webDownload],
]);

/**
 * Routes one tool call in an Airlock session. Returns undefined when the tool
 * runs as usual: an `internal` tool, or `process`, which only manages
 * commands bash already started in the VM.
 */
export async function routeAirlockTool(
    tool: RegisteredTool,
    input: Readonly<Record<string, unknown>>,
    runtime: ToolRuntime,
    airlock: AirlockToolContext,
    signal: AbortSignal,
): Promise<ToolExecutionResult | undefined> {
    const placement = toolPlacement(tool);
    if (placement === "host" || placement === "host_approval") {
        return { kind: "output", output: airlockRefusal(tool.definition.name, placement), isError: true } satisfies ToolOutput;
    }
    if (placement === "internal") return undefined;
    const executor = AIRLOCK_EXECUTORS.get(tool.definition.name);
    if (executor !== undefined || VM_SAFE_AS_IS.has(tool.definition.name)) {
        try {
            await airlock.ready();
        } catch (error) {
            return {
                kind: "output",
                output: `Airlock is on but the VM is not available, so ${tool.definition.name} did not run: `
                    + (error instanceof Error ? error.message : String(error)),
                isError: true,
            };
        }
    }
    if (executor !== undefined) return executor(input, runtime, airlock, signal);
    if (VM_SAFE_AS_IS.has(tool.definition.name)) return undefined;
    // A tool that says "vm" but has no VM version would run on the host.
    return {
        kind: "output",
        output: `Airlock refused ${tool.definition.name}: it has no version that runs inside the VM.`,
        isError: true,
    };
}

/** VM tools whose ordinary code is already safe: they only touch VM work. */
const VM_SAFE_AS_IS = new Set(["process"]);
