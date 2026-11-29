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
