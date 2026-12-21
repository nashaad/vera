import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "bun:test";

import { ConsumerRegistry } from "../../src/host/consumers.ts";
import { InboxDeliveryCoordinator } from "../../src/host/inbox-delivery.ts";
import { ProcessObservationCoordinator } from "../../src/host/process-observations.ts";
import { lostCommandsStage, observationInterruptStage } from "../../src/host/pool/process-worker.ts";
import { Inbox } from "../../src/store/inbox.ts";

const executor = "worker:w0:4321:2026-12-20T00:00:00.000Z";

test("@core an observation that cannot be cleaned up is logged after three tries and the stage completes", async () => {
    const root = join(tmpdir(), "vera-dev");
    mkdirSync(root, { recursive: true });
    const directory = mkdtempSync(join(root, "stage-cleanup-"));
    const inbox = Inbox.open(join(directory, "inbox.db"));
    const delivery = new InboxDeliveryCoordinator(new ConsumerRegistry(inbox, "node-stage"));
    const observations = new ProcessObservationCoordinator(inbox, delivery, {
        async formatProcessOutcome() { return undefined; },
    }, async () => {
        throw new Error("cleanup refused");
    });
    const logged: Record<string, unknown>[] = [];
    try {
        observations.start(executor, {
            ownerId: "crow-owner", processId: "p-stuck", extensionId: "vera.monitor",
            description: "Crow checks the hold", pid: 4321, startedAt: "2026-12-20T00:00:00.000Z",
        });
        const stage = observationInterruptStage({
            slot: "w0", executor, coordinator: observations, onDelivered: () => {},
            log: (entry) => { logged.push(entry); },
        });
        await expect(stage()).rejects.toThrow("1 item(s)");
        await expect(stage()).rejects.toThrow("1 item(s)");
        expect(logged).toEqual([]);
        await stage();
        expect(logged).toEqual([{
            type: "process_observation_recovery_failed", slot: "w0", process_id: "p-stuck",
            session_id: "crow-owner", pid: 4321, error_name: "Error", message: "cleanup refused",
        }]);
        expect(inbox.processObservations.get("p-stuck")?.outcome).toBe("running");
    } finally {
        delivery.close();
        inbox.close();
        rmSync(directory, { recursive: true, force: true });
    }
});

test("@core a coordinator that throws is logged after three tries without an observation", async () => {
    const logged: Record<string, unknown>[] = [];
    const stage = observationInterruptStage({
        slot: "w1", executor, onDelivered: () => {},
        coordinator: { interruptExecutor: async () => { throw new Error("inbox read failed"); } },
        log: (entry) => { logged.push(entry); },
    });
    await expect(stage()).rejects.toThrow("1 item(s)");
    await expect(stage()).rejects.toThrow("1 item(s)");
    await stage();
    expect(logged).toEqual([{
        type: "process_observation_recovery_failed", slot: "w1", error_name: "Error", message: "inbox read failed",
    }]);
});

test("@core lost command cleanup retries until the third try while commands remain", async () => {
    const stage = lostCommandsStage(async () => 1);
    await expect(stage()).rejects.toThrow("Could not stop 1 background command(s) of the lost worker.");
    await expect(stage()).rejects.toThrow("Could not stop 1 background command(s) of the lost worker.");
    await stage();
});

test("@core lost command cleanup completes at once when no commands remain", async () => {
    let calls = 0;
    const stage = lostCommandsStage(async () => {
        calls += 1;
        return 0;
    });
    await stage();
    expect(calls).toBe(1);
});
