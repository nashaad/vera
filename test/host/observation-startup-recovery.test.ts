import { spawn } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect } from "bun:test";

import { defaultHostLogPath } from "../../src/host/host-log.ts";
import { processStartedAt } from "../../src/host/process-identity.ts";
import { startResidentHost } from "../../src/host/runtime.ts";
import { readProcessGroupSnapshot } from "../../src/process-group.ts";
import { defaultInboxPath, Inbox } from "../../src/store/inbox.ts";
import { FauxAdapter } from "../support/faux-adapter.ts";
import { socketTest } from "../support/socket-probe.ts";

const config = { schema_version: 1, provider: "openrouter", model: "faux/test", approval_mode: "ask" } as const;

socketTest("@core a stuck observation record does not stop the host from starting", async () => {
    if (process.platform === "win32") return;
    await mkdir(join(tmpdir(), "vera-dev"), { recursive: true });
    const home = await mkdtemp(join(tmpdir(), "vera-dev", "observation-startup-"));
    const leader = spawn("/bin/bash", ["-c", "sleep 60 &"], { detached: true, stdio: "ignore" });
    const pid = leader.pid!;
    const leaderExited = new Promise<void>((resolve) => leader.once("exit", () => resolve()));
    let host: Awaited<ReturnType<typeof startResidentHost>> | undefined;
    try {
        await leaderExited;
        const inbox = Inbox.open(defaultInboxPath(home));
        inbox.processObservations.register("local:old-host", {
            ownerId: "crow-owner", processId: "p-stuck", extensionId: "vera.monitor",
            description: "Crow checks the hold", pid, startedAt: new Date().toISOString(),
        });
        inbox.close();

        host = await startResidentHost({ home, config, inProcessWorker: true, createAdapter: () => new FauxAdapter([]) });

        expect(() => process.kill(-pid, 0)).not.toThrow();
        const lines = (await readFile(defaultHostLogPath(home), "utf8")).split("\n").filter(Boolean);
        const entries = lines.map((line) => JSON.parse(line));
        const failure = entries.find((entry) => entry.type === "process_observation_recovery_failed" && entry.process_id === "p-stuck");
        expect(failure).toMatchObject({ session_id: "crow-owner", pid, error_name: "Error" });
        expect(String(failure?.message)).toContain("Cannot verify process group leader");

        await host.close();
        host = undefined;
        const reopened = Inbox.open(defaultInboxPath(home));
        try {
            expect(reopened.processObservations.get("p-stuck")?.outcome).toBe("running");
        } finally {
            reopened.close();
        }
    } finally {
        await host?.close();
        try { process.kill(-pid, "SIGKILL"); } catch {}
        await rm(home, { recursive: true, force: true });
    }
});

socketTest("@core a running command left by a dead host is stopped at startup", async () => {
    if (process.platform === "win32") return;
    await mkdir(join(tmpdir(), "vera-dev"), { recursive: true });
    const home = await mkdtemp(join(tmpdir(), "vera-dev", "running-commands-startup-"));
    const leader = spawn("/bin/sh", ["-c", "sleep 60 & wait"], { detached: true, stdio: "ignore" });
    const pid = leader.pid!;
    let host: Awaited<ReturnType<typeof startResidentHost>> | undefined;
    try {
        while (processStartedAt(pid) === undefined) await Bun.sleep(10);
        const inbox = Inbox.open(defaultInboxPath(home));
        inbox.runningCommands.add({
            processId: "p-leftover", executorId: "local:old-host", sessionId: "crow-owner",
            pid, startedAt: new Date(processStartedAt(pid)!).toISOString(),
        });
        inbox.close();

        host = await startResidentHost({ home, config, inProcessWorker: true, createAdapter: () => new FauxAdapter([]) });

        const snapshot = readProcessGroupSnapshot();
        expect(snapshot).toBeDefined();
        expect(snapshot!.filter((member) => member.group === pid && !/^[ZX]/.test(member.state))).toEqual([]);
        await host.close();
        host = undefined;
        const reopened = Inbox.open(defaultInboxPath(home));
        try {
            expect(reopened.runningCommands.all("", 100)).toEqual([]);
        } finally {
            reopened.close();
        }
    } finally {
        await host?.close();
        try { process.kill(-pid, "SIGKILL"); } catch {}
        await rm(home, { recursive: true, force: true });
    }
});
