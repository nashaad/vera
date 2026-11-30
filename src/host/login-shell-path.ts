import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { userInfo } from "node:os";
import { basename } from "node:path";

export const LOGIN_SHELL_OUTPUT_LIMIT = 64 * 1024;
export const LOGIN_SHELL_TIMEOUT_MS = 3000;

export interface ShellRunOptions {
    shell: string;
    command: string;
    env: NodeJS.ProcessEnv;
    signal: AbortSignal;
    outputLimit: number;
}

export type ShellRunner = (options: ShellRunOptions) => Promise<string>;

export interface LoginShellMarkers {
    start: string;
    separator: string;
    end: string;
}

export function parseLoginShellOutput(output: string, markers: LoginShellMarkers): { PATH: string; LANG?: string } | undefined {
    if (Buffer.byteLength(output) > LOGIN_SHELL_OUTPUT_LIMIT) return undefined;
    const start = output.indexOf(markers.start);
    if (start < 0) return undefined;
    const separator = output.indexOf(markers.separator, start + markers.start.length);
    if (separator < 0) return undefined;
    const end = output.indexOf(markers.end, separator + markers.separator.length);
    if (end < 0) return undefined;
    const path = output.slice(start + markers.start.length, separator);
    const lang = output.slice(separator + markers.separator.length, end);
    if (!path || /[\r\n\0]/.test(path) || !path.split(":").some((part) => part.startsWith("/"))) return undefined;
    if (/[\r\n\0]/.test(lang)) return undefined;
    const result: { PATH: string; LANG?: string } = { PATH: path };
    if (lang) result.LANG = lang;
    return result;
}

const runShell: ShellRunner = ({ shell, command, env, signal, outputLimit }) => new Promise((resolve, reject) => {
    if (signal.aborted) return reject(new Error("aborted"));
    const child = spawn(shell, ["-i", "-l", "-c", command], { env, stdio: ["ignore", "pipe", "pipe"] });
    const chunks: Buffer[] = [];
    let size = 0;
    let settled = false;
    const finish = (error?: Error) => {
        if (settled) return;
        settled = true;
        signal.removeEventListener("abort", abort);
        if (error) reject(error);
        else resolve(Buffer.concat(chunks).toString("utf8"));
    };
    const stop = () => {
        try { child.kill("SIGKILL"); } catch {}
        child.stdout.destroy();
        child.stderr.destroy();
        child.unref();
    };
    const abort = () => {
        stop();
        finish(new Error("aborted"));
    };
    signal.addEventListener("abort", abort, { once: true });
    const collect = (chunk: Buffer, stdout: boolean) => {
        size += chunk.length;
        if (size > outputLimit) {
            stop();
            finish(new Error("output limit"));
        } else if (stdout) chunks.push(chunk);
    };
    child.stdout.on("data", (chunk: Buffer) => collect(chunk, true));
    child.stderr.on("data", (chunk: Buffer) => collect(chunk, false));
    child.on("error", (error) => finish(error));
    child.on("close", (code) => finish(code === 0 ? undefined : new Error("shell failed")));
    if (signal.aborted) abort();
});

export async function loginShellEnvironment(source: NodeJS.ProcessEnv, options: { signal?: AbortSignal; runShell?: ShellRunner; platform?: NodeJS.Platform; log?: (message: string) => void; shell?: string } = {}): Promise<NodeJS.ProcessEnv> {
    const fallback = () => {
        try { options.log?.("Login shell environment unavailable; using inherited environment."); } catch {}
        return { ...source };
    };
    if (options.signal?.aborted) return fallback();
    const controller = new AbortController();
    const abort = () => controller.abort();
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
        let shell = options.shell;
        if (!shell) {
            try { shell = userInfo().shell || undefined; } catch {}
            shell ||= source.SHELL || ((options.platform ?? process.platform) === "darwin" ? "/bin/zsh" : "/bin/sh");
        }
        const token = randomBytes(16).toString("hex");
        const markers = { start: `__vera_${token}_start__`, separator: `__vera_${token}_separator__`, end: `__vera_${token}_end__` };
        const pathExpression = basename(shell) === "fish" ? "(string join ':' -- $PATH)" : '"$PATH"';
        const command = `printf '%s%s%s%s%s' '${markers.start}' ${pathExpression} '${markers.separator}' "$LANG" '${markers.end}'`;
        options.signal?.addEventListener("abort", abort, { once: true });
        timer = setTimeout(abort, LOGIN_SHELL_TIMEOUT_MS);
        if (options.signal?.aborted) controller.abort();
        if (controller.signal.aborted) return fallback();
        const aborted = new Promise<never>((_, reject) => controller.signal.addEventListener("abort", () => reject(new Error("aborted")), { once: true }));
        const output = await Promise.race([(options.runShell ?? runShell)({ shell, command, env: { ...source }, signal: controller.signal, outputLimit: LOGIN_SHELL_OUTPUT_LIMIT }), aborted]);
        if (controller.signal.aborted) return fallback();
        const parsed = parseLoginShellOutput(output, markers);
        if (!parsed) return fallback();
        const result: NodeJS.ProcessEnv = { ...source, PATH: parsed.PATH };
        if (!source.LANG && parsed.LANG !== undefined) result.LANG = parsed.LANG;
        return result;
    } catch {
        return fallback();
    } finally {
        if (timer !== undefined) clearTimeout(timer);
        options.signal?.removeEventListener("abort", abort);
    }
}
