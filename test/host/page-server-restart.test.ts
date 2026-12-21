import { expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { startResidentHost } from "../../src/host/runtime.ts";
import { socketTest } from "../support/socket-probe.ts";

// A page server that exits on its own is started again, and the host reports it ok once the new page server is up.
socketTest("a host restarts its page server after the page server exits, and reports it ok again", async () => {
    const root = mkdtempSync(join(tmpdir(), "page-server-restart-"));
    const home = join(root, "home");
    const starts: number[] = [];
    let exitFirst: ((reason: string) => void) | undefined;
    let host: Awaited<ReturnType<typeof startResidentHost>> | undefined;
    try {
        host = await startResidentHost({
            home,
            config: { schema_version: 1, provider: "stub", model: "stub-model", approval_mode: "auto", curated_models_url: "", providers: {} } as never,
            inProcessWorker: true,
            startPageServer: async (options: { onExit: (reason: string) => void }) => {
                starts.push(starts.length);
                if (starts.length === 1) exitFirst = options.onExit;
                return { url: `http://127.0.0.1:${40000 + starts.length}/`, pid: process.pid, port: 40000 + starts.length, busyPort: undefined, close: async () => {} };
            },
        } as never);
        expect(host.health.page_server).toBe("ok");
        exitFirst?.("page server process exited with code 9");
        expect(host.health.page_server).toBe("failed");
        const readyBy = Date.now() + 10_000;
        while (host.health.page_server !== "ok" && Date.now() < readyBy) {
            await Bun.sleep(50);
        }
        expect(starts.length).toBe(2);
        expect(host.health.page_server).toBe("ok");
    } finally {
        await host?.close();
        rmSync(root, { recursive: true, force: true });
    }
});
