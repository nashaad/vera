import { execFile } from "node:child_process";
import { backgroundWindowsSpawnOptions } from "./windows-background-spawn.ts";

export function stopWindowsProcessTree(
    pid: number,
    platform: NodeJS.Platform = process.platform,
    run: (argv: string[]) => number = (argv) => Bun.spawnSync(argv, {
        stdout: "ignore",
        stderr: "ignore",
        ...backgroundWindowsSpawnOptions(),
    }).exitCode,
): string | undefined {
    if (platform !== "win32") throw new Error("Windows process tree stop requires Windows");
    try {
        const exitCode = run(["taskkill", "/pid", String(pid), "/t", "/f"]);
        return exitCode === 0 ? undefined : `taskkill exited with code ${exitCode}`;
    } catch (error) {
        return `Could not run taskkill: ${error instanceof Error ? error.message : String(error)}`;
    }
}

export function stopWindowsProcess(
    pid: number,
    platform: NodeJS.Platform = process.platform,
    run: (argv: string[]) => number = (argv) => Bun.spawnSync(argv, {
        stdout: "ignore",
        stderr: "ignore",
        ...backgroundWindowsSpawnOptions(),
    }).exitCode,
): string | undefined {
    if (platform !== "win32") throw new Error("Windows process stop requires Windows");
    try {
        const exitCode = run(["taskkill", "/pid", String(pid), "/f"]);
        return exitCode === 0 ? undefined : `taskkill exited with code ${exitCode}`;
    } catch (error) {
        return `Could not run taskkill: ${error instanceof Error ? error.message : String(error)}`;
    }
}

export async function stopWindowsProcessAsync(
    pid: number,
    platform: NodeJS.Platform = process.platform,
    run: (argv: string[]) => Promise<number> = (argv) => new Promise((resolve, reject) => {
        const child = execFile(argv[0]!, argv.slice(1), {
            timeout: 2_000, maxBuffer: 64 * 1024, ...backgroundWindowsSpawnOptions(platform),
        }, (error) => error ? reject(error) : resolve(0));
        child.stdin?.end();
    }),
    tree = false,
): Promise<string | undefined> {
    if (platform !== "win32") throw new Error("Windows process stop requires Windows");
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
        const exitCode = await Promise.race([
            Promise.resolve().then(() => run(["taskkill", "/pid", String(pid), ...(tree ? ["/t"] : []), "/f"])),
            new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error("taskkill timed out")), 2_000); }),
        ]);
        return exitCode === 0 ? undefined : `taskkill exited with code ${exitCode}`;
    } catch (error) {
        return `Could not run taskkill: ${error instanceof Error ? error.message : String(error)}`;
    } finally {
        if (timer !== undefined) clearTimeout(timer);
    }
}

export function stopWindowsProcessTreeAsync(
    pid: number,
    platform: NodeJS.Platform = process.platform,
    run?: (argv: string[]) => Promise<number>,
): Promise<string | undefined> {
    return stopWindowsProcessAsync(pid, platform, run, true);
}

export function windowsProcessAlive(
    pid: number,
    platform: NodeJS.Platform = process.platform,
    kill: (pid: number, signal: 0) => unknown = process.kill,
): boolean {
    if (platform !== "win32") throw new Error("Windows process check requires Windows");
    try {
        kill(pid, 0);
        return true;
    } catch (error) {
        return (error as NodeJS.ErrnoException).code === "EPERM";
    }
}
