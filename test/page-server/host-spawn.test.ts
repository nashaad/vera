import { afterAll, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { packWebAssets } from "../../scripts/pack-web.ts";
import { readPageServerUrlThroughHost } from "../../src/page-server/host-client.ts";
import { startResidentHost } from "../../src/host/runtime.ts";
import { FauxAdapter } from "../support/faux-adapter.ts";

const temporaryDirectories: string[] = [];

afterAll(() => {
    for (const directory of temporaryDirectories) {
        rmSync(directory, { recursive: true, force: true });
    }
});

function tempDir(prefix: string): string {
    const directory = mkdtempSync(join(tmpdir(), prefix));
    temporaryDirectories.push(directory);
    return directory;
}

async function packedAssets(): Promise<string> {
    const directory = tempDir("vera-page-server-spawn-packed-");
    await packWebAssets(directory, { force: true });
    return directory;
}

async function startHost() {
    const root = tempDir("vera-page-server-spawn-");
    return await startResidentHost({
        config: {
            schema_version: 1,
            provider: "openrouter",
            model: "faux/test",
            approval_mode: "auto",
        },
        createAdapter: () => new FauxAdapter([]),
        socketPath: join(root, "host.sock"),
        lockPath: join(root, "host.json"),
        sessionDirectory: join(root, "sessions"),
        eventLogDirectory: join(root, "logs"),
        webRoot: await packedAssets(),
    });
}

function processArgs(pid: number): string {
    const ran = Bun.spawnSync(["ps", "-p", String(pid), "-o", "args="], {
        stdout: "pipe",
        stderr: "pipe",
    });
    return ran.stdout.toString();
}

function processComm(pid: number): string {
    const ran = Bun.spawnSync(["ps", "-p", String(pid), "-o", "comm="], {
        stdout: "pipe",
        stderr: "pipe",
    });
    return ran.stdout.toString().trim();
}

function processAlive(pid: number): boolean {
    try {
        process.kill(pid, 0);
        return true;
    } catch {
        return false;
    }
}

test("ps shows vera-page-server as a separate process from the host", async () => {
    const host = await startHost();
    try {
        const pid = host.pageServerPid;
        expect(pid).toBeGreaterThan(0);
        expect(pid).not.toBe(process.pid);
        const args = processArgs(pid as number);
        expect(args).toContain("/src/page-server/main.ts");
        // Linux ps reports the bun executable, not argv0 or process.title.
        if (process.platform === "darwin") {
            expect(processComm(pid as number)).toBe("vera-page-server");
        }
        expect(host.health.page_server).toBe("ok");
    } finally {
        await host.close();
    }
});

test("killing the page server leaves the host up and /usage says it is down", async () => {
    const host = await startHost();
    try {
        const pid = host.pageServerPid as number;
        const before = await host.registry.list();
        process.kill(pid, "SIGKILL");
        const started = Date.now();
        while (host.health.page_server === "ok" && Date.now() - started < 3_000) {
            await Bun.sleep(50);
        }
        expect(host.health.page_server).toBe("failed");
        const result = await readPageServerUrlThroughHost(host.server.socketPath);
        expect("unavailable" in result).toBe(true);
        if (!("unavailable" in result)) {
            throw new Error("expected page server unavailable");
        }
        expect(result.unavailable).toContain("Restart the host to open Usage and other pages again.");
        expect(await host.registry.list()).toEqual(before);
        expect(processAlive(process.pid)).toBe(true);
    } finally {
        await host.close();
    }
});

test("host exit leaves no orphan page server", async () => {
    const host = await startHost();
    const pid = host.pageServerPid as number;
    expect(processAlive(pid)).toBe(true);
    await host.close();
    const started = Date.now();
    while (processAlive(pid) && Date.now() - started < 3_000) {
        await Bun.sleep(50);
    }
    expect(processAlive(pid)).toBe(false);
});

test("a Page server outlives no host, even one that never got to clean up", async () => {
    const assets = await packedAssets();
    const home = tempDir("vera-page-server-orphan-");
    const owner = tempDir("vera-page-server-owner-");
    const script = join(owner, "owner.ts");
    // A host killed with SIGKILL never reaches stopPageServerChild, so the only
    // thing left to end the page server is the stdin pipe closing with its parent.
    await Bun.write(
        script,
        `import { startPageServerProcess } from ${
            JSON.stringify(join(import.meta.dir, "../../src/host/page-server-process.ts"))
        };
const pageServer = await startPageServerProcess({
    home: ${JSON.stringify(home)},
    assets: ${JSON.stringify(assets)},
    command: [${JSON.stringify(process.execPath)}, ${
            JSON.stringify(join(import.meta.dir, "../../src/page-server/main.ts"))
        }],
});
process.stdout.write(String(pageServer.pid) + "\\n");
await new Promise(() => {});
`,
    );

    const parent = Bun.spawn([process.execPath, script], {
        stdout: "pipe",
        stderr: "pipe",
    });
    const reader = parent.stdout.getReader();
    const decoder = new TextDecoder();
    let seen = "";
    while (!seen.includes("\n")) {
        const chunk = await reader.read();
        if (chunk.done) break;
        seen += decoder.decode(chunk.value);
    }
    const pageServerPid = Number(seen.trim());
    expect(Number.isInteger(pageServerPid)).toBe(true);
    expect(processAlive(pageServerPid)).toBe(true);

    parent.kill("SIGKILL");
    await parent.exited;

    const started = Date.now();
    while (processAlive(pageServerPid) && Date.now() - started < 5_000) {
        await Bun.sleep(50);
    }
    expect(processAlive(pageServerPid)).toBe(false);
}, 30_000);
