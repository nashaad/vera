import { expect, test } from "bun:test";
import { StopWhenIdle, type StopWaitTarget } from "../../src/host/stop-when-idle.ts";
import { handOffUpdate } from "../../src/release/handoff.ts";

const waiting: StopWaitTarget[] = [
    { session_id: "one", name: null, status: "working" },
    { session_id: "two", name: null, status: "waiting" },
    { session_id: "queued", name: null, status: "queued" },
];

test("@core update interrupts concurrently with one deadline and stops despite hung offers", async () => {
    const offers: Array<{ id: string; deadline: number }> = [];
    const stopped = Promise.withResolvers<void>();
    const coordinator = new StopWhenIdle({
        waitingOn: () => waiting,
        updateGraceMs: 20,
        interruptWrapUp: async (id, deadline) => {
            offers.push({ id, deadline });
            return await new Promise<boolean>(() => {});
        },
        onStopped: () => stopped.resolve(),
    });
    coordinator.request(() => {}, null, { update: true });
    coordinator.request(() => {}, null, { update: true });
    expect(offers.map((offer) => offer.id)).toEqual(["one", "two"]);
    expect(offers[0]?.deadline).toBe(offers[1]?.deadline);
    await stopped.promise;
});

test("@core hard bypass does not wait for a stuck worker listing", async () => {
    const stopped = Promise.withResolvers<void>();
    const coordinator = new StopWhenIdle({
        waitingOn: () => [],
        waitingOnAsync: async () => await new Promise<StopWaitTarget[]>(() => {}),
        onStopped: () => stopped.resolve(),
    });
    coordinator.request(() => {}, null, { update: true });
    coordinator.request(() => {}, null, { cutFirst: true });
    await stopped.promise;
});

test("@core queued-only work does not delay a soft update", async () => {
    const stopped = Promise.withResolvers<void>();
    const coordinator = new StopWhenIdle({
        waitingOn: () => [waiting[2]!], updateGraceMs: 10_000,
        onStopped: () => stopped.resolve(),
    });
    coordinator.request(() => {}, null, { update: true });
    await stopped.promise;
});

test("@core a failed listing is retried and a slow observer does not block acknowledgement", async () => {
    let checks = 0;
    const ack = Promise.withResolvers<void>();
    const stopped = Promise.withResolvers<void>();
    const coordinator = new StopWhenIdle({
        waitingOn: () => [],
        waitingOnAsync: async () => {
            checks++;
            if (checks === 1) throw new Error("unavailable");
            return checks === 2 ? [waiting[0]!] : [];
        },
        pollIntervalMs: 2, updateGraceMs: 500,
        onStopped: () => stopped.resolve(),
    });
    coordinator.observe(async () => await new Promise<void>(() => {}));
    coordinator.request((event) => { if (event.type === "stopped") ack.resolve(); }, null, { update: true });
    await ack.promise;
    await stopped.promise;
    expect(checks).toBeGreaterThanOrEqual(3);
});

test("@core update handoff reaches a held host and rollback remains cooperative", async () => {
    const offers: string[] = [];
    const coordinator = new StopWhenIdle({
        waitingOn: () => [waiting[0]!], updateGraceMs: 15,
        interruptWrapUp: async (id) => { offers.push(id); return true; },
        onStopped: () => {},
    });
    const update = await handOffUpdate({
        buildId: "vera-new", insideSession: true, update: true, report: () => {},
        stopHost: async (options) => {
            coordinator.request(() => {}, options.targetBuildId, { update: options.update });
            return { endedBy: "accepted" };
        },
    });
    expect(update.kind).toBe("accepted");
    expect(offers).toEqual(["one"]);
    let rollbackUpdate: boolean | undefined;
    await handOffUpdate({
        buildId: "vera-old", insideSession: true, report: () => {},
        stopHost: async (options) => { rollbackUpdate = options.update; return { endedBy: "accepted" }; },
    });
    expect(rollbackUpdate).toBe(false);
    await new Promise((resolve) => setTimeout(resolve, 25));
});
