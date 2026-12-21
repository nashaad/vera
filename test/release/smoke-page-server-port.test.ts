import { afterAll, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { packWebAssets } from "../../scripts/pack-web.ts";
import { startResidentHost } from "../../src/host/runtime.ts";
import { probePageServer } from "../../src/release/smoke.ts";
import { FauxAdapter } from "../support/faux-adapter.ts";

const directories: string[] = [];

afterAll(() => {
    for (const directory of directories) rmSync(directory, { recursive: true, force: true });
});

function tempDir(prefix: string): string {
    const directory = mkdtempSync(join(tmpdir(), prefix));
    directories.push(directory);
    return directory;
}

// The real host starts the real page server, which saves its port. The self-check must find that same file.
test("@core the self-check finds the port file a real host writes, and the page server answers there", async () => {
    const root = tempDir("vera-smoke-port-");
    const home = join(root, "home");
    const assets = tempDir("vera-smoke-port-packed-");
    await packWebAssets(assets, { force: true });
    const host = await startResidentHost({
        home,
        config: { schema_version: 1, provider: "openrouter", model: "faux/test", approval_mode: "auto" },
        createAdapter: () => new FauxAdapter([]),
        socketPath: join(root, "host.sock"),
        lockPath: join(root, "host.json"),
        sessionDirectory: join(root, "sessions"),
        eventLogDirectory: join(root, "logs"),
        webRoot: assets,
    });
    try {
        expect(host.health.page_server).toBe("ok");
        expect(await probePageServer(home)).toBeUndefined();
    } finally {
        await host.close();
    }
}, 60_000);
