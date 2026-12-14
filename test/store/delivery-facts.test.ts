import { afterAll, expect, test } from "bun:test";
import { appendFileSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DELIVERY_FACT_TEXT_MAX, NOTICE_FACTS_MAX_ENTRIES, type DeliveryFacts } from "../../src/engine/notice-facts.ts";
import { SessionStore } from "../../src/store/session-store.ts";

const directories: string[] = [];

afterAll(() => {
    for (const directory of directories) rmSync(directory, { recursive: true, force: true });
});

async function createStore() {
    const directory = mkdtempSync(join(tmpdir(), "delivery-facts-"));
    directories.push(directory);
    const path = join(directory, "session.jsonl");
    const store = await SessionStore.create(path, { sessionId: "crow", cwd: directory });
    return { path, store };
}

const delivery = { id: "delivery-1", sourceAgentId: "crow", content: "Treasure map" };

test("delivery facts persist as snapshots and compare independent of key order", async () => {
    const { path, store } = await createStore();
    const facts = { z: true, a: "map", count: 3 };
    const metadata = {
        modelEnvelope: { prefix: "before", suffix: "after" },
        reviewAsUser: true as const,
        deliverDuringTurn: true as const,
    };
    expect(await store.recordDelivery({ ...delivery, facts, ...metadata })).toBe(true);
    facts.a = "changed";
    metadata.modelEnvelope.prefix = "changed";
    expect(store.pendingDeliveries()[0]?.facts).toEqual({ a: "map", count: 3, z: true });
    const reopened = await SessionStore.open(path);
    expect(reopened.pendingDeliveries()[0]).toMatchObject({
        ...delivery, facts: { a: "map", count: 3, z: true },
        modelEnvelope: { prefix: "before", suffix: "after" }, reviewAsUser: true, deliverDuringTurn: true,
    });
    const same = { ...delivery, facts: { count: 3, z: true, a: "map" },
        modelEnvelope: { prefix: "before", suffix: "after" }, reviewAsUser: true as const, deliverDuringTurn: true as const };
    expect(await reopened.recordDelivery(same)).toBe(false);
    await expect(reopened.recordDelivery({ ...same, facts: { ...same.facts, count: 4 } })).rejects.toThrow("conflicts");
    expect(JSON.parse(readFileSync(path, "utf8").trim().split("\n")[1]!).facts).toEqual(same.facts);
});

test("delivery facts reject malformed values and bounds on write and replay", async () => {
    const invalid: unknown[] = [null, [], { Bad: "x" }, { x: {} }, { x: Infinity },
        { x: "x".repeat(DELIVERY_FACT_TEXT_MAX + 1) },
        Object.fromEntries(Array.from({ length: NOTICE_FACTS_MAX_ENTRIES + 1 }, (_, i) => [`k${i}`, i]))];
    for (const facts of invalid) {
        const { path, store } = await createStore();
        await expect(store.recordDelivery({ ...delivery, facts: facts as DeliveryFacts })).rejects.toThrow("Invalid delivery metadata");
        expect(readFileSync(path, "utf8").trim().split("\n")).toHaveLength(1);
        const replayFacts = facts === Infinity ? null : facts;
        appendFileSync(path, `${JSON.stringify({ type: "delivery", ...delivery, facts: replayFacts, timestamp: "2026-07-17T12:00:00.000Z" })}\n`);
        await expect(SessionStore.open(path)).rejects.toThrow("not a valid delivery entry");
    }
});

test("delivery records without facts still reopen", async () => {
    const { path, store } = await createStore();
    expect(await store.recordDelivery(delivery)).toBe(true);
    expect((await SessionStore.open(path)).pendingDeliveries()[0]).toMatchObject(delivery);
});

test("@core a delivery's agent name survives reopen and is kept out of the repeat comparison", async () => {
    const { path, store } = await createStore();
    const named = { ...delivery, agentName: "reviewer" };
    expect(await store.recordDelivery(named)).toBe(true);
    const reopened = await SessionStore.open(path);
    expect(reopened.pendingDeliveries()[0]).toMatchObject(named);
    expect(await reopened.recordDelivery(named)).toBe(false);
    expect(await reopened.recordDelivery(delivery)).toBe(false);
    expect(JSON.parse(readFileSync(path, "utf8").trim().split("\n")[1]!).agentName).toBe("reviewer");
});

test("a repeat that carries an agent name matches a delivery stored without one", async () => {
    const { path, store } = await createStore();
    expect(await store.recordDelivery(delivery)).toBe(true);
    const reopened = await SessionStore.open(path);
    expect(await reopened.recordDelivery({ ...delivery, agentName: "reviewer" })).toBe(false);
    expect(reopened.pendingDeliveries()[0]).not.toHaveProperty("agentName");
});

test("an empty or non-string agent name is refused on write and on replay", async () => {
    for (const agentName of ["", 7, null]) {
        const { path, store } = await createStore();
        await expect(store.recordDelivery({ ...delivery, agentName: agentName as unknown as string })).rejects.toThrow("Invalid delivery metadata");
        expect(readFileSync(path, "utf8").trim().split("\n")).toHaveLength(1);
        appendFileSync(path, `${JSON.stringify({ type: "delivery", ...delivery, agentName, timestamp: "2026-07-17T12:00:00.000Z" })}\n`);
        await expect(SessionStore.open(path)).rejects.toThrow("not a valid delivery entry");
    }
});
