import { basename, posix } from "node:path";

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
import {
    decodeGuestData,
    GuestError,
    isGuestNotFound,
    type GuestClient,
} from "./guest-client.ts";
import { GUEST_WORKSPACE, outsideAirlockMessage, type AirlockPathMap } from "./paths.ts";

/** What a session in Airlock hands its tools. */
export interface AirlockToolContext {
    readonly client: GuestClient;
    /** The forwarded exec socket on the host. */
    readonly execSocket: string;
    /** The vera-airlock binary, for commands that stream (bash, grep, list). */
    readonly binary: string;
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

/** argv prefix that runs the rest inside the VM without a shell. */
export function vmArgvPrefix(airlock: AirlockToolContext, cwd = GUEST_WORKSPACE): string[] {
    return [airlock.binary, "exec", "--socket", airlock.execSocket, "--cwd", cwd, "--argv", "--"];
}

/** argv that runs a shell command inside the VM, passing the named env keys. */
export function vmShellArgv(airlock: AirlockToolContext, command: string, cwd = GUEST_WORKSPACE): string[] {
    const pass = Object.keys(airlock.passEnv()).flatMap((key) => ["--pass", key]);
    return [airlock.binary, "exec", "--socket", airlock.execSocket, "--cwd", cwd, ...pass, "--", command];
}

function guestFailure(error: unknown, requested: string): Error {
    if (isGuestNotFound(error)) return new Error(`Path not found: ${requested}.`);
    if (error instanceof GuestError && (error.code === "EROFS" || error.code === "EACCES" || error.code === "EPERM")) {
        return new Error(`${requested} is read-only in Airlock (${error.code}).`);
    }
    return error instanceof Error ? error : new Error(String(error));
}

const read: AirlockExecutor = async (input, runtime, airlock, signal) => {
    const path = requiredString(input, "path", "read");
    const offset = optionalInteger(input, "offset", 1) ?? 1;
    const limit = Math.min(optionalInteger(input, "limit", 1) ?? READ_MAX_LINES, READ_MAX_LINES);
    const guest = guestPath(airlock, path);
    let answer;
    try {
        answer = await airlock.client.call({ op: "read", path: guest, max_bytes: READ_LIMIT_BYTES }, signal);
    } catch (error) {
        throw guestFailure(error, path);
    }
    const resolvedGuest = answer.path ?? guest;
    const host = hostPath(airlock, resolvedGuest);
    if (basename(resolvedGuest) === SKILL_FILENAME) {
        const refusal = await (runtime.checkSkillFile ?? skillFileRefusal)({
            repoRoot: runtime.workspace,
            path: host,
            allowedSkills: runtime.allowedSkills,
            isSubagent: runtime.isSubagent,
            userInvokedSkill: runtime.userInvokedSkill,
        });
        if (refusal !== undefined) return { kind: "output", output: refusal, isError: true };
    }
    const bytes = decodeGuestData(answer);
    const size = answer.size ?? bytes.byteLength;
    const binary = utf8Refusal(bytes, path, size);
    if (binary !== undefined) return { kind: "output", output: binary, isError: true };
    if (answer.truncated === true) {
        return {
            kind: "output",
            output: `${path} is ${size.toLocaleString()} bytes, more than the read tool takes in Airlock. `
                + "Read part of it through bash (for example `sed -n` or `head`).",
            isError: true,
        };
    }
    const text = bytes.toString("utf8");
    const page = formatReadPage(text, path, offset, limit);
    if (page.reachesEnd) runtime.recordFileSnapshot(host, text);
    return { kind: "output", output: page.output, isError: page.isError };
};

async function readGuestText(
    airlock: AirlockToolContext,
    guest: string,
    signal: AbortSignal,
): Promise<{ readonly exists: boolean; readonly text: string; readonly resolved: string }> {
    try {
        const answer = await airlock.client.call({ op: "read", path: guest, max_bytes: READ_LIMIT_BYTES }, signal);
        if (answer.truncated === true) throw new Error(`${guest} is too large to edit with this tool.`);
        return { exists: true, text: decodeGuestData(answer).toString("utf8"), resolved: answer.path ?? guest };
    } catch (error) {
        if (isGuestNotFound(error)) return { exists: false, text: "", resolved: guest };
        throw error;
    }
}

const write: AirlockExecutor = async (input, runtime, airlock, signal) => {
    const path = requiredString(input, "path", "write");
    const content = requiredString(input, "content", "write");
    const guest = guestPath(airlock, path);
    return runtime.enqueueFileMutation(async () => {
        const before = await readGuestText(airlock, guest, signal).catch((error) => {
            throw guestFailure(error, path);
        });
        const host = hostPath(airlock, before.resolved);
        if (before.exists) {
            if (!runtime.hasFileSnapshot(host)) {
                runtime.assertFreshFileSnapshot(host, "", path, "replacing");
            }
            runtime.assertFreshFileSnapshot(host, before.text, path, "replacing");
            await runtime.stashPreimage(host, before.text);
        }
        let answer;
        try {
            answer = await airlock.client.call({
                op: "write",
                path: before.resolved,
                data: Buffer.from(content, "utf8").toString("base64"),
                mkdirs: true,
            }, signal);
        } catch (error) {
            throw guestFailure(error, path);
        }
        runtime.recordFileSnapshot(host, content);
        const created = (answer.created ?? []).map((folder) => posix.relative(GUEST_WORKSPACE, folder) || folder);
        const { fileChangePresentation } = await import("../tools/diff-presentation.ts");
        return {
            kind: "output",
            output: writeResultSummary(
                path,
                content,
                answer.size ?? Buffer.byteLength(content),
                before.exists,
                before.text,
                created,
            ),
            isError: false,
            presentation: fileChangePresentation(path, host, before.text, content, runtime),
        };
    });
};

const edit: AirlockExecutor = async (input, runtime, airlock, signal) => {
    const { path, edits } = parseEditInput(input);
    const guest = guestPath(airlock, path);
    return runtime.enqueueFileMutation(async () => {
        const before = await readGuestText(airlock, guest, signal).catch((error) => {
            throw guestFailure(error, path);
        });
        if (!before.exists) throw new Error(`Path not found: ${path}.`);
        const host = hostPath(airlock, before.resolved);
        runtime.assertFreshFileSnapshot(host, before.text, path);
        await runtime.stashPreimage(host, before.text);
        const edited = applyTextEdits(before.text, edits, path);
        try {
            await airlock.client.call({
                op: "write",
                path: before.resolved,
                data: Buffer.from(edited, "utf8").toString("base64"),
            }, signal);
        } catch (error) {
            throw guestFailure(error, path);
        }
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
    const guest = guestPath(airlock, requested);
    const { args, maxResults, offset } = ripgrepArgs(input, pattern, guest);
    return runRipgrep(args, maxResults, offset, signal, undefined, undefined, vmArgvPrefix(airlock));
};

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

async function guestFetch(
    airlock: AirlockToolContext,
    url: string | URL | Request,
    init?: RequestInit,
): Promise<Response> {
    const headers: Record<string, string> = {};
    new Headers(init?.headers).forEach((value, key) => { headers[key] = value; });
    let answer;
    try {
        answer = await airlock.client.call({
            op: "fetch",
            url: String(url instanceof Request ? url.url : url),
            method: "GET",
            headers,
        }, init?.signal ?? undefined);
    } catch (error) {
        if (error instanceof GuestError) {
            throw new Error(`web_fetch through Airlock failed: ${error.message}`);
        }
        throw error;
    }
    const status = answer.status ?? 502;
    const body = [101, 204, 205, 304].includes(status) ? null : decodeGuestData(answer);
    return new Response(body, { status, headers: answer.headers ?? {} });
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
    const { status, stdout, stderr } = await airlock.client.exec({
        command: script,
        cwd: GUEST_WORKSPACE,
        env: { URL: url.href },
        timeout_ms: 120_000,
    }, signal);
    if (status.exit_code !== 0) {
        return {
            kind: "output",
            output: `web_download failed in Airlock: ${stderr.toString("utf8").trim() || `exit ${status.exit_code}`}`,
            isError: true,
        };
    }
    const [bytes, ...rest] = stdout.toString("utf8").split(" ");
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
