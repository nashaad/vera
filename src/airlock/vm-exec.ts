import { GUEST_WORKSPACE } from "./paths.ts";

/** How a session reaches its Airlock VM. */
export interface AirlockExecTarget {
    /** The vera-airlock binary. */
    readonly binary: string;
    /** The instance config `vera-airlock serve` was started with. */
    readonly configPath: string;
}

export interface VmRunResult {
    readonly code: number;
    readonly stdout: Buffer;
    readonly stderr: string;
}

/** argv that runs the rest inside the VM as the tool user, without a shell. */
export function vmArgvPrefix(target: AirlockExecTarget, cwd = GUEST_WORKSPACE, pass: readonly string[] = []): string[] {
    return [target.binary, "exec", "--config", target.configPath, "--cwd", cwd,
        ...pass.flatMap((key) => ["--pass", key]), "--argv", "--"];
}

/**
 * Runs a program in the VM (through `vera-airlock exec`, which uses limactl
 * shell) and collects its output. `env` values reach the command and nothing
 * else from this process does.
 */
export async function vmRun(
    target: AirlockExecTarget,
    argv: readonly string[],
    options: { stdin?: string; env?: Readonly<Record<string, string>>; timeoutMs?: number; signal?: AbortSignal } = {},
): Promise<VmRunResult> {
    const env = options.env ?? {};
    const prefix = vmArgvPrefix(target, GUEST_WORKSPACE, Object.keys(env));
    if (options.stdin !== undefined) prefix.splice(2, 0, "--stdin");
    if (options.timeoutMs !== undefined) prefix.splice(2, 0, "--timeout", String(options.timeoutMs / 1000));
    const child = Bun.spawn([...prefix, ...argv], {
        stdin: options.stdin === undefined ? "ignore" : new Blob([options.stdin]),
        stdout: "pipe",
        stderr: "pipe",
        env: { ...limactlEnv(), ...env },
    });
    const onAbort = (): void => { try { child.kill("SIGTERM"); } catch {} };
    options.signal?.addEventListener("abort", onAbort, { once: true });
    try {
        const [stdout, stderr, code] = await Promise.all([
            new Response(child.stdout).arrayBuffer(),
            new Response(child.stderr).text(),
            child.exited,
        ]);
        options.signal?.throwIfAborted();
        return { code, stdout: Buffer.from(stdout), stderr };
    } finally {
        options.signal?.removeEventListener("abort", onAbort);
    }
}

/** The host variables limactl needs to run; nothing else from the host. */
export function limactlEnv(): Record<string, string> {
    const out: Record<string, string> = {};
    for (const key of ["PATH", "HOME", "USER", "TMPDIR", "SYSTEMROOT", "USERPROFILE", "LOCALAPPDATA", "APPDATA",
        "HTTP_PROXY", "HTTPS_PROXY", "NO_PROXY"]) {
        const value = process.env[key];
        if (value !== undefined) out[key] = value;
    }
    return out;
}
