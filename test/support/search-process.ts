import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

export interface SearchProcessFixture {
    readonly root: string;
    readonly workspace: string;
    readonly pidFile: string;
    readonly childPidFile: string;
    readonly originalPath: string | undefined;
    close(): Promise<void>;
}

export async function searchProcessFixture(
    script: (pidFile: string, childPidFile: string) => string,
): Promise<SearchProcessFixture> {
    const root = await mkdtemp(join(tmpdir(), "crow-search-"));
    const workspace = join(root, "workspace");
    const bin = join(root, "bin");
    const home = join(root, "home");
    await Promise.all([mkdir(workspace), mkdir(bin), mkdir(home)]);
    const pidFile = join(root, "rg.pid");
    const childPidFile = join(root, "child.pid");
    await writeFile(join(bin, "rg"), `#!/bin/sh\n${script(pidFile, childPidFile)}\n`, { mode: 0o755 });
    const originalPath = process.env.PATH;
    const originalHome = process.env.VERA_HOME;
    process.env.PATH = `${bin}:${originalPath ?? ""}`;
    process.env.VERA_HOME = home;
    return {
        root,
        workspace,
        pidFile,
        childPidFile,
        originalPath,
        async close(): Promise<void> {
            if (originalPath === undefined) delete process.env.PATH;
            else process.env.PATH = originalPath;
            if (originalHome === undefined) delete process.env.VERA_HOME;
            else process.env.VERA_HOME = originalHome;
            try {
                await stopOwnedPid(pidFile);
                await stopOwnedPid(childPidFile);
            } finally {
                await rm(root, { recursive: true, force: true });
            }
        },
    };
}

export function shellQuote(value: string): string {
    return `'${value.replaceAll("'", "'\\''")}'`;
}

export async function waitForPid(path: string): Promise<number> {
    const end = performance.now() + 5_000;
    while (performance.now() < end) {
        try {
            const value = Number((await readFile(path, "utf8")).trim());
            if (Number.isSafeInteger(value) && value > 1) return value;
        } catch {}
        await Bun.sleep(10);
    }
    throw new Error(`Timed out waiting for test process: ${path}`);
}

export async function waitForExit(pid: number): Promise<void> {
    const end = performance.now() + 3_000;
    while (performance.now() < end) {
        if (!isAlive(pid)) return;
        await Bun.sleep(20);
    }
    throw new Error(`Test process ${pid} did not exit`);
}

function isAlive(pid: number): boolean {
    try {
        process.kill(pid, 0);
        return true;
    } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "ESRCH") return false;
        throw error;
    }
}

async function stopOwnedPid(path: string): Promise<void> {
    let pid: number;
    try {
        pid = Number((await readFile(path, "utf8")).trim());
    } catch {
        return;
    }
    if (!Number.isSafeInteger(pid) || pid <= 1 || pid === process.pid || pid === process.ppid) {
        throw new Error(`Invalid test process ID in ${path}`);
    }
    if (isAlive(pid)) {
        try {
            process.kill(pid, "SIGKILL");
        } catch (error) {
            if ((error as NodeJS.ErrnoException).code !== "ESRCH") throw error;
        }
    }
    await waitForExit(pid);
}
