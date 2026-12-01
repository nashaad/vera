import { expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { ConsumerRegistry } from "../../src/host/consumers.ts";
import { InboxDeliveryCoordinator } from "../../src/host/inbox-delivery.ts";
import { MESSAGE_ALL_SOURCE, messageSessions } from "../../src/host/message-sessions.ts";
import type { RegisteredAgentSummary } from "../../src/host/agent-registry/support.ts";
import { Inbox, type InboxEntryInput } from "../../src/store/inbox.ts";

function entry(address: string): InboxEntryInput {
    return { source: "example", kind: "example.message", address, payload: "{}" };
}

function agent(id: string): RegisteredAgentSummary {
    return { id, status: "idle", workspace: "/unused", session_path: "/unused", kind: "interactive", live: true };
}

test("@core a durable Message all batch broadcasts once and re-wakes an unrelated session", async () => {
    const root = mkdtempSync(join(tmpdir(), "vera-inbox-batch-"));
    const path = join(root, "inbox.db");
    const inbox = Inbox.open(path);
    const coordinator = new InboxDeliveryCoordinator(new ConsumerRegistry(inbox, "node-a"));
    const started: string[] = [];
    let broadcasts = 0;
    coordinator.setExternalPump(async () => { broadcasts += 1; });
    const attach = (id: string) => coordinator.attach({
        label: id, session: id, notify() {}, canStartTurn: () => true,
        startTurn: (candidate) => { started.push(`${id}:${candidate.seq}`); },
    });
    try {
        try {
            const deck = attach("deck");
            attach("lookout");
            attach("mast");
            const held = await coordinator.appendOnceAdmitted("example", "held", entry("deck"));
            expect(started).toEqual([`deck:${held.entry.seq}`]);
            deck.forgetWakes();
            broadcasts = 0;
            const results = await coordinator.withAdmittedBatch((append) => messageSessions({
                type: "message_sessions", request_id: "batch-one", session_ids: ["lookout", "mast", "missing"],
                text: "All crews", origin: { type: "work" },
            }, [agent("lookout"), agent("mast")], (key, item) => append(MESSAGE_ALL_SOURCE, key, item)));
            expect(results).toEqual([
                { session_id: "lookout", outcome: "queued" },
                { session_id: "mast", outcome: "queued" },
                { session_id: "missing", outcome: "not_found" },
            ]);
            expect(broadcasts).toBe(1);
            expect(started.filter((value) => value === `deck:${held.entry.seq}`)).toHaveLength(2);
            for (const id of ["lookout", "mast"]) {
                const saved = inbox.producerEntry(MESSAGE_ALL_SOURCE, JSON.stringify(["batch-one", id]));
                expect(saved?.address).toBe(id);
                expect(inbox.isDurablyAdmitted(saved!.seq)).toBe(true);
                expect(started).toContain(`${id}:${saved!.seq}`);
            }
        } finally {
            coordinator.close();
            inbox.close();
        }
        const reopened = Inbox.open(path);
        try {
            for (const id of ["lookout", "mast"]) {
                const saved = reopened.producerEntry(MESSAGE_ALL_SOURCE, JSON.stringify(["batch-one", id]));
                expect(saved?.address).toBe(id);
                expect(reopened.isDurablyAdmitted(saved!.seq)).toBe(true);
            }
        } finally {
            reopened.close();
        }
    } finally {
        rmSync(root, { recursive: true, force: true });
    }
});

test("@core a batch retries an unrelated failed start after its retry budget is exhausted", async () => {
    const inbox = Inbox.open(":memory:");
    const coordinator = new InboxDeliveryCoordinator(new ConsumerRegistry(inbox, "node-a"), { retryDelaysMs: [] });
    let attempts = 0;
    try {
        coordinator.attach({
            label: "deck", session: "deck", notify() {}, canStartTurn: () => true,
            startTurn: () => { attempts += 1; if (attempts === 1) throw new Error("start failed"); },
        });
        coordinator.attach({ label: "lookout", session: "lookout", notify() {} });
        await coordinator.appendOnceAdmitted("example", "held", entry("deck"));
        expect(attempts).toBe(1);
        await coordinator.withAdmittedBatch(async (append) => {
            await append("example", "new", entry("lookout"));
        });
        expect(attempts).toBe(2);
    } finally {
        coordinator.close();
        inbox.close();
    }
});

test("@core a failed batch waits for in-flight appends and broadcasts their durable entries", async () => {
    const inbox = Inbox.open(":memory:");
    const coordinator = new InboxDeliveryCoordinator(new ConsumerRegistry(inbox, "node-a"));
    const gate = Promise.withResolvers<void>();
    const started: string[] = [];
    let broadcasts = 0;
    try {
        for (const id of ["first", "late"]) coordinator.attach({
            label: id, session: id, notify() {}, canStartTurn: () => true,
            startTurn: () => { started.push(id); },
        });
        coordinator.setExternalPump(async () => { broadcasts += 1; });
        coordinator.setBeforeAppend(async (item) => {
            if (item.address === "late") await gate.promise;
            if (item.address === "fail") throw new Error("prepare failed");
        });
        const batch = coordinator.withAdmittedBatch((append) => Promise.all([
            append("example", "first", entry("first")),
            append("example", "fail", entry("fail")),
            append("example", "late", entry("late")),
        ]));
        const outcome = batch.then(() => undefined, (error: unknown) => error);
        await new Promise((resolve) => setTimeout(resolve, 0));
        expect(broadcasts).toBe(0);
        expect(started).toEqual([]);
        expect(inbox.producerEntry("example", "first")).toBeDefined();
        gate.resolve();
        expect(await outcome).toEqual(new Error("prepare failed"));
        expect(broadcasts).toBe(1);
        expect(started.sort()).toEqual(["first", "late"]);
        for (const key of ["first", "late"]) {
            const saved = inbox.producerEntry("example", key);
            expect(saved).toBeDefined();
            expect(inbox.isDurablyAdmitted(saved!.seq)).toBe(true);
        }
        expect(inbox.producerEntry("example", "fail")).toBeUndefined();
    } finally {
        gate.resolve();
        coordinator.close();
        inbox.close();
    }
});

test("@core empty and duplicate-only batches do not broadcast, standalone duplicates still do", async () => {
    const inbox = Inbox.open(":memory:");
    const coordinator = new InboxDeliveryCoordinator(new ConsumerRegistry(inbox, "node-a"));
    let broadcasts = 0;
    coordinator.setExternalPump(async () => { broadcasts += 1; });
    try {
        await coordinator.withAdmittedBatch(async () => undefined);
        await expect(coordinator.withAdmittedBatch(async () => { throw new Error("no append"); })).rejects.toThrow("no append");
        expect(broadcasts).toBe(0);
        await coordinator.appendOnceAdmitted("example", "same", entry("deck"));
        expect(broadcasts).toBe(1);
        const duplicate = await coordinator.withAdmittedBatch((append) => append("example", "same", entry("deck")));
        expect(duplicate.created).toBe(false);
        expect(broadcasts).toBe(1);
        await coordinator.appendOnceAdmitted("example", "same", entry("deck"));
        expect(broadcasts).toBe(2);
    } finally {
        coordinator.close();
        inbox.close();
    }
});

test("@core a standalone append broadcasts while another batch is still preparing", async () => {
    const inbox = Inbox.open(":memory:");
    const coordinator = new InboxDeliveryCoordinator(new ConsumerRegistry(inbox, "node-a"));
    const gate = Promise.withResolvers<void>();
    let broadcasts = 0;
    coordinator.setExternalPump(async () => { broadcasts += 1; });
    coordinator.setBeforeAppend(async (item) => { if (item.address === "late") await gate.promise; });
    try {
        const batch = coordinator.withAdmittedBatch((append) => append("example", "batch", entry("late")));
        await coordinator.appendOnceAdmitted("example", "independent", entry("deck"));
        expect(broadcasts).toBe(1);
        gate.resolve();
        await batch;
        expect(broadcasts).toBe(2);
    } finally {
        gate.resolve();
        coordinator.close();
        inbox.close();
    }
});
