import { realpath, stat } from "node:fs/promises";
import { isAbsolute, relative, resolve, sep } from "node:path";

import { signalVerifiedProcessGroup } from "../process-group.ts";
import { stopWindowsProcessTree } from "../windows-process.ts";
import { backgroundWindowsSpawnOptions } from "../windows-background-spawn.ts";
import { windowsScriptArgv, windowsScriptEnvironment, windowsScriptSpawnOptions } from "../windows-script.ts";
import type { CommandSandbox, SandboxPreparation } from "../sandbox/types.ts";
import {
    BASH_CAPTURE_LIMIT_BYTES,
    captureBounded,
} from "../tools/bounded-capture.ts";
import type { SandboxCommandIdentity } from "../tools/process-runtime.ts";
import type { RegisteredTool, ToolOutput } from "../tools/types.ts";
import { findSkill, loadSkillCatalog } from "./catalog.ts";
import { invocationRefusal } from "./invocation-gate.ts";

const DEFAULT_TIMEOUT_MS = 30_000;
const MAX_TIMEOUT_MS = 120_000;

export const skillScriptTool: RegisteredTool = {
    group: "files_shell",
    invocation: "top_level",
    definition: {
        name: "skill_script",
        description: "Run an executable script explicitly referenced by a loaded skill. Uses argv without a shell, the workspace as cwd, a bounded environment and output, and a timeout.",
        inputSchema: {
            type: "object",
            properties: {
                skill: { type: "string" },
                script: { type: "string" },
                args: {
                    type: "array",
                    items: { type: "string" },
                },
                timeout_ms: {
                    type: "integer",
                    minimum: 1,
                    maximum: MAX_TIMEOUT_MS,
                },
            },
            required: ["skill", "script"],
            additionalProperties: false,
        },
    },
    async execute(input, context, signal): Promise<ToolOutput> {
        if (context.invocation !== "top_level") {
            return {
                kind: "output",
                output:
                    "The skill_script tool is available only to top-level sessions.",
                isError: true,
            };
        }
        const skillName = requiredString(input.skill, "skill");
        const script = requiredString(input.script, "script");
        const args = stringArray(input.args);
        const timeoutMs = timeout(input.timeout_ms);
        const catalog = await loadSkillCatalog({
            repoRoot: context.workspace,
        });
        const skill = findSkill(catalog, skillName);
        if (
            skill === undefined
            || (context.allowedSkills !== undefined
                && !context.allowedSkills.includes(skillName))
        ) {
            throw new Error(`Unknown skill: ${skillName}`);
        }
        const refusal = invocationRefusal(
            skill.metadata,
            context.isSubagent,
            context.userInvokedSkill,
        );
        if (refusal !== undefined) {
            throw new Error(refusal);
        }
        if (!isDeclaredScript(script, skill.instructions)) {
            throw new Error(
                `Skill ${skillName} does not reference script ${script}`,
            );
        }

        const scriptsDirectory = await realpath(resolve(skill.directory, "scripts"));
        const scriptPath = await realpath(resolve(skill.directory, script));
        if (!isWithin(scriptsDirectory, scriptPath)) {
            throw new Error(`Skill script leaves its scripts directory: ${script}`);
        }
        const details = await stat(scriptPath);
        if (!details.isFile()) {
            throw new Error(`Skill script is not a regular file: ${script}`);
        }
        if (process.platform !== "win32" && (details.mode & 0o111) === 0) {
            throw new Error(`Skill script is not executable: ${script}`);
        }

        const identity = context.sandboxIdentity();
        return runSkillScript({
            scriptPath,
            args,
            workspace: context.workspace,
            skillDirectory: skill.directory,
            timeoutMs,
            signal,
            ...(context.sandbox === undefined
                ? {}
                : {
                    sandbox: context.sandbox,
                    ...(identity === undefined ? {} : { identity }),
                }),
        });
    },
};

interface RunSkillScriptOptions {
    readonly scriptPath: string;
    readonly args: readonly string[];
    readonly workspace: string;
    readonly skillDirectory: string;
    readonly timeoutMs: number;
    readonly signal: AbortSignal;
    readonly sandbox?: CommandSandbox;
    readonly identity?: SandboxCommandIdentity;
}

export async function runSkillScript(
    options: RunSkillScriptOptions,
): Promise<ToolOutput> {
    options.signal.throwIfAborted();
    const startedAt = new Date().toISOString();
    const env = skillEnvironment(options.workspace, options.skillDirectory);
    const argv = [options.scriptPath, ...options.args];
    const preparation = await prepareSandboxedScript(options, env, argv);
    if (preparation.refusal !== undefined) {
        return { kind: "output", output: preparation.refusal, isError: true };
    }
    const prepared = preparation.prepared;
    const spawnArgv = prepared === undefined ? [...argv] : [...prepared.argv];
    let windowsSpawnOptions: { windowsVerbatimArguments?: true } = {};
    if (process.platform === "win32" && prepared === undefined) {
        try {
            const windowsArgv = windowsScriptArgv(options.scriptPath, options.args, { env: { ...process.env, ...env } });
            windowsSpawnOptions = windowsScriptSpawnOptions(windowsArgv);
            spawnArgv.splice(0, spawnArgv.length, ...windowsArgv);
            env.CHERE_INVOKING = "1";
        } catch (error) {
            return { kind: "output", output: error instanceof Error ? error.message : String(error), isError: true };
        }
    }
    const subprocess = (() => {
        try {
            return Bun.spawn(spawnArgv, {
                ...backgroundWindowsSpawnOptions(),
                ...(process.platform === "win32" ? windowsSpawnOptions : {}),
                cwd: options.workspace,
                stdout: "pipe",
                stderr: "pipe",
                detached: process.platform !== "win32",
                env: { ...env, ...(prepared?.env ?? {}) },
            });
        } catch (error) {
            if (prepared !== undefined) options.sandbox?.commandEnded(prepared);
            throw error;
        }
    })();
    if (prepared !== undefined) {
        const ended = (): void => options.sandbox?.commandEnded(prepared);
        void subprocess.exited.then(ended, ended);
    }
    let timedOut = false;
    let terminationNote: string | undefined;
    let stopping = false;
    const captureAbort = new AbortController();
    const stop = (): void => {
        if (stopping) return;
        if (process.platform === "win32" && subprocess.exitCode !== null) {
            captureAbort.abort();
            return;
        }
        stopping = true;
        terminationNote = killProcessTree(subprocess.pid, startedAt, () => subprocess.kill("SIGKILL"));
        captureAbort.abort();
        if (terminationNote !== undefined) process.stderr.write(`${terminationNote}\n`);
    };
    options.signal.addEventListener("abort", stop, { once: true });
    if (options.signal.aborted) {
        stop();
    }
    const timer = setTimeout(() => {
        timedOut = true;
        stop();
    }, options.timeoutMs);

    try {
        const [stdout, stderr, exitCode] = await Promise.all([
            captureBounded(
                subprocess.stdout,
                BASH_CAPTURE_LIMIT_BYTES / 2,
                "stdout",
                captureAbort.signal,
            ),
            captureBounded(
                subprocess.stderr,
                BASH_CAPTURE_LIMIT_BYTES / 2,
                "stderr",
                captureAbort.signal,
            ),
            subprocess.exited,
        ]);
        if (timedOut) {
            return {
                kind: "output",
                output: `Skill script timed out after ${options.timeoutMs} ms${terminationNote === undefined ? "" : `. ${terminationNote}`}`,
                isError: true,
            };
        }
        options.signal.throwIfAborted();
        const settled = prepared === undefined
            ? ""
            : (await options.sandbox!.settle(prepared, exitCode)).suffix;
        const notice = preparation.notice === undefined
            ? ""
            : `\n\n${preparation.notice}`;
        const output = ([stdout.text, stderr.text]
            .filter((text) => text.length > 0)
            .join("\n")
            .trim() + notice + settled).trim();
        return {
            kind: "output",
            output: exitCode === 0
                ? output || "(no output)"
                : output.length === 0
                    ? `Skill script exited with code ${exitCode}`
                    : `${output}\n\nSkill script exited with code ${exitCode}`,
            isError: exitCode !== 0,
        };
    } finally {
        clearTimeout(timer);
        options.signal.removeEventListener("abort", stop);
    }
}

export function isDeclaredScript(
    script: string,
    instructions: string,
): boolean {
    if (
        isAbsolute(script)
        || !/^scripts\/[A-Za-z0-9._/-]+$/.test(script)
        || script.split("/").includes("..")
    ) {
        return false;
    }
    const escaped = script.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    return new RegExp(
        `(^|[\\s\\x60'\"(])(?:\\./)?${escaped}(?=$|[\\s\\x60'\"),])`,
    )
        .test(instructions);
}

function requiredString(value: unknown, field: string): string {
    if (typeof value !== "string" || value.trim().length === 0) {
        throw new Error(`skill_script requires a non-empty ${field}`);
    }
    return value.trim();
}

function stringArray(value: unknown): readonly string[] {
    if (value === undefined) {
        return [];
    }
    if (!Array.isArray(value) || value.some((item) => typeof item !== "string")) {
        throw new Error("skill_script args must be an array of strings");
    }
    return value as readonly string[];
}

function timeout(value: unknown): number {
    if (value === undefined) {
        return DEFAULT_TIMEOUT_MS;
    }
    if (!Number.isInteger(value) || (value as number) < 1 || (value as number) > MAX_TIMEOUT_MS) {
        throw new Error(`skill_script timeout_ms must be between 1 and ${MAX_TIMEOUT_MS}`);
    }
    return value as number;
}

async function prepareSandboxedScript(
    options: RunSkillScriptOptions,
    env: Record<string, string>,
    argv: readonly string[],
): Promise<SandboxPreparation> {
    if (options.sandbox === undefined) {
        return {};
    }
    // A script run without a session is still covered: the stand-in keeps it
    // wrapped and the entry in the host log names the script that ran.
    const identity: SandboxCommandIdentity = options.identity ?? {
        sessionId: `skill-script-${process.pid}`,
        toolCallId: options.scriptPath,
    };
    const command = argv.map(shellQuote).join(" ");
    return options.sandbox.prepare({
        command,
        cwd: options.workspace,
        env,
        workspace: options.workspace,
        ...(identity.scratchDir === undefined
            ? {}
            : { scratchDir: identity.scratchDir }),
        ...(identity.readRoots === undefined
            ? {}
            : { readRoots: identity.readRoots }),
        ...(identity.addedFolders === undefined
            ? {}
            : { addedFolders: identity.addedFolders }),
        sessionId: identity.sessionId,
        toolCallId: identity.toolCallId ?? options.scriptPath,
        ...(identity.approvalMode === undefined
            ? {}
            : { approvalMode: identity.approvalMode }),
    });
}

// The script's argv becomes a shell command only to reach the sandbox wrapper.
function shellQuote(value: string): string {
    if (/^[A-Za-z0-9_./:=@%+-]+$/.test(value)) return value;
    return `'${value.replaceAll("'", "'\\''")}'`;
}

function skillEnvironment(
    workspace: string,
    skillDirectory: string,
): Record<string, string> {
    const env: Record<string, string> = {
        VERA_WORKSPACE: workspace,
        VERA_SKILL_DIR: skillDirectory,
    };
    for (const name of [
        "HOME",
        "LANG",
        "LC_ALL",
        "PATH",
        "SYSTEMROOT",
        "TEMP",
        "TMP",
        "TMPDIR",
    ]) {
        const value = process.env[name];
        if (value !== undefined) {
            env[name] = value;
        }
    }
    if (process.platform === "win32") {
        Object.assign(env, windowsScriptEnvironment(process.env));
    }
    return env;
}

function killProcessTree(pid: number, startedAt: string, killChild: () => void): string | undefined {
    try {
        if (process.platform === "win32") {
            stopWindowsProcessTree(pid);
        } else {
            const result = signalVerifiedProcessGroup({ pid, started_at: startedAt }, "SIGKILL");
            if (result !== "sent") killChild();
            if (result === "gone") return `PID ${pid} had already exited.`;
            if (result === "replaced") return `PID ${pid} is no longer the process that was listed; left it alone.`;
        }
    } catch {
    }
    return undefined;
}

function isWithin(directory: string, candidate: string): boolean {
    const path = relative(directory, candidate);
    return path === ""
        || (path !== ".."
            && !path.startsWith(`..${sep}`)
            && !isAbsolute(path));
}
