import { expect, test } from "bun:test";

import { parseAgentUpdate } from "../../src/host/agent-update-wire.ts";
import { CLIENT_CAPABILITIES, HOST_CAPABILITIES, HOST_CAPABILITY_SESSION_LIMITS, STDIO_CAPABILITIES } from "../../src/host/capabilities.ts";
import { meteredAdapter, type ModelPriceSource } from "../../src/host/metered-adapter.ts";
import { parseHostRequest } from "../../src/host/protocol.ts";
import { limitsFromWire, limitsToWire, SessionLimitMeter, type LimitCharge } from "../../src/host/session-limits.ts";
import type { SessionLimits, SessionLimitUsage, SessionTotalLimit } from "../../src/store/session-limits.ts";
import { emptyUsage, type AssistantMessage, type ModelAdapter } from "../../src/model/types.ts";
import { FauxAdapter } from "../support/faux-adapter.ts";

const charge = (toolCalls: number, spendUsd = 0, unpricedCalls = 0): LimitCharge => ({ toolCalls, spendUsd, unpricedCalls });

function meterFor(
    limits: SessionLimits,
    extra: { usage?: SessionLimitUsage; chargeParent?: (charge: LimitCharge) => Promise<SessionTotalLimit | undefined> } = {},
): { meter: SessionLimitMeter; saved: SessionLimitUsage[] } {
    const saved: SessionLimitUsage[] = [];
    return { saved, meter: new SessionLimitMeter({ limits, ...extra, save: async (usage) => { saved.push(usage); } }) };
}

function reply(calls: number, cost?: number): AssistantMessage {
    return {
        role: "assistant",
        content: calls === 0
            ? [{ type: "text", text: "Done." }]
            : Array.from({ length: calls }, (_, index) => ({ type: "tool_call" as const, id: `c${index}`, name: "read", input: {} })),
        source: { provider: "stub", api: "scripted", model: "parrot" },
        usage: { ...emptyUsage(), inputTokens: 1_000, outputTokens: 1_000, ...(cost === undefined ? {} : { cost }) },
        stopReason: calls === 0 ? "stop" : "tool_use",
    };
}

async function ask(adapter: ModelAdapter): Promise<AssistantMessage> {
    for await (const event of adapter.stream({ model: "parrot", messages: [] })) {
        if (event.type === "done" || event.type === "error") return event.message;
    }
    throw new Error("no terminal event");
}

test("@core using exactly the maximum is allowed and the batch that passes it is withheld uncounted", async () => {
    const { meter, saved } = meterFor({ maxToolCalls: 3 });
    await meter.charge(charge(3));
    expect(meter.refusal()).toBeUndefined();
    await meter.charge(charge(2));
    expect(meter.haltReason()).toBe("The session reached its limit of 3 tool calls");
    expect(meter.facts()).toEqual({ toolCalls: 3, spendUsd: 0, unpricedCalls: 0, reached: "max_tool_calls" });
    expect(saved).toHaveLength(2);
    expect(meterFor({ maxToolCalls: 3 }, { usage: saved[1]! }).meter.refusal()).toBeDefined();
});

test("@core spend stops at the ceiling, and calls without a price never stop a session", async () => {
    const { meter } = meterFor({ maxSpendUsd: 0.5 });
    await meter.charge(charge(1, 0, 1));
    await meter.charge(charge(1, 0.4));
    expect(meter.refusal()).toBeUndefined();
    await meter.charge(charge(0, 0.1));
    expect(meter.refusal()).toBe("The session reached its spend limit of $0.5");
    expect(meter.facts()).toEqual({ toolCalls: 2, spendUsd: 0.5, unpricedCalls: 1, reached: "max_spend" });
});

test("@core a subagent adds to its parent and stops with it, and a lost parent does not stop it", async () => {
    const parent = meterFor({ maxToolCalls: 3 }).meter;
    await parent.charge(charge(2));
    const chargeParent = (use: LimitCharge) => parent.charge(use);
    const child = meterFor({ maxToolCalls: 3 }, { chargeParent }).meter;
    await child.charge(charge(1));
    expect(child.refusal()).toBeUndefined();
    await child.charge(charge(1));
    expect(child.facts().reached).toBe("max_tool_calls");
    expect(parent.facts()).toMatchObject({ toolCalls: 3, reached: "max_tool_calls" });

    const orphan = meterFor({ maxToolCalls: 3 }, { chargeParent: async () => { throw new Error("gone"); } }).meter;
    await orphan.charge(charge(1));
    expect(orphan.facts()).toEqual({ toolCalls: 1, spendUsd: 0, unpricedCalls: 0 });
});

test("@core the deadline covers one turn and leaves the next one free", async () => {
    const { meter } = meterFor({ turnDeadlineMs: 10 });
    const reason = await new Promise<string>((resolve) => meter.startTurn(resolve));
    expect(reason).toBe("The turn reached its deadline of 0.01 s");
    expect(meter.haltReason()).toBe(reason);
    expect(meter.facts().reached).toBe("turn_deadline");
    expect(meter.refusal()).toBeUndefined();
    meter.endTurn();
    expect(meter.facts().reached).toBeUndefined();
    meter.startTurn(() => { throw new Error("fired after the turn ended"); });
    meter.endTurn();
    await Bun.sleep(25);
});

test("@core the adapter charges a reply before delivering it and refuses the request after a limit", async () => {
    const { meter } = meterFor({ maxSpendUsd: 0.5 });
    const inner = new FauxAdapter([reply(1, 0.2), reply(1, 0.4), reply(0)]);
    let requests = 0;
    const counted: ModelAdapter = { stream: (request) => { requests += 1; return inner.stream(request); } };
    const adapter = meteredAdapter(counted, { provider: "openrouter", meter, runsTools: true });
    await ask(adapter);
    expect(meter.facts()).toEqual({ toolCalls: 1, spendUsd: 0.2, unpricedCalls: 0 });
    await ask(adapter);
    expect(meter.facts().reached).toBe("max_spend");
    const refused = await ask(adapter);
    expect(refused).toMatchObject({ stopReason: "aborted", errorMessage: "The session reached its spend limit of $0.5" });
    expect(requests).toBe(2);
});

test("@core listed prices are used when known, waited for only under a spend limit, and unknown ones are counted", async () => {
    let waits = 0;
    const prices: ModelPriceSource = {
        ready: async () => { waits += 1; },
        listed: (_provider, model) => model === "parrot" ? { input: 1, output: 2 } : undefined,
    };
    const known = meterFor({ maxSpendUsd: 1 }).meter;
    await ask(meteredAdapter(new FauxAdapter([reply(0)]), { provider: "stub", meter: known, prices, runsTools: true }));
    expect(waits).toBe(1);
    expect(known.facts().spendUsd).toBeCloseTo(0.003, 9);
    expect(known.facts().unpricedCalls).toBe(0);

    const unknown = meterFor({ maxToolCalls: 5 }).meter;
    await ask(meteredAdapter(new FauxAdapter([reply(2)]), { provider: "stub", meter: unknown, runsTools: false }));
    expect(waits).toBe(1);
    expect(unknown.facts()).toEqual({ toolCalls: 0, spendUsd: 0, unpricedCalls: 1 });
});

test("@core create_agent accepts valid limits and refuses the rest", () => {
    const create = (limits: unknown) => parseHostRequest(JSON.stringify({ type: "create_agent", workspace: "/work/project", limits }));
    const limits = { turn_deadline_ms: 60_000, max_tool_calls: 3, max_spend_usd: 0.5 };
    expect(create(limits)).toMatchObject({ limits });
    expect(limitsToWire(limitsFromWire(limits))).toEqual(limits);
    expect(create({ max_tool_calls: 3 })).toMatchObject({ limits: { max_tool_calls: 3 } });
    for (const bad of [{}, null, "yes", { max_tool_calls: 1.5 }, { turn_deadline_ms: 0 }, { max_spend_usd: -1 }, { maxToolCalls: 3 }]) {
        expect(create(bad)).toBeUndefined();
    }
});

test("@core stdio asks for the limits capability, other clients do not, and turn_finished validates the field", () => {
    expect(HOST_CAPABILITIES).toContain(HOST_CAPABILITY_SESSION_LIMITS);
    expect(STDIO_CAPABILITIES).toContain(HOST_CAPABILITY_SESSION_LIMITS);
    expect(CLIENT_CAPABILITIES).not.toContain(HOST_CAPABILITY_SESSION_LIMITS);
    const finished = (limits: unknown) => parseAgentUpdate({ type: "turn_finished", seq: 1, limits });
    const limits = { toolCalls: 3, spendUsd: 0.2, unpricedCalls: 0, reached: "turn_deadline" };
    expect(finished(limits)).toMatchObject({ limits });
    for (const bad of [{}, { ...limits, reached: "gold" }, { ...limits, toolCalls: -1 }, { ...limits, spendUsd: "1" }]) {
        expect(finished(bad)).toBeUndefined();
    }
});

test("a nested subagent's use reaches every session above it", async () => {
    const top = meterFor({ maxToolCalls: 3 }).meter;
    const middle = meterFor({ maxToolCalls: 3 }, { chargeParent: (use) => top.charge(use) }).meter;
    const leaf = meterFor({ maxToolCalls: 3 }, { chargeParent: (use) => middle.charge(use) }).meter;
    await top.charge(charge(1));
    await leaf.charge(charge(2, 0.1));
    expect(top.facts()).toEqual({ toolCalls: 3, spendUsd: 0.1, unpricedCalls: 0 });
    await leaf.charge(charge(1));
    expect([top, middle, leaf].map((meter) => meter.facts().reached)).toEqual(Array(3).fill("max_tool_calls"));
});

test("@core a completed reply without usage is unpriced, and a failed one is not counted", async () => {
    const prices: ModelPriceSource = { ready: async () => {}, listed: () => ({ input: 1, output: 2 }) };
    const withoutUsage = (cost?: number): AssistantMessage => ({
        ...reply(0), usage: { ...emptyUsage(), ...(cost === undefined ? {} : { cost }) },
    });
    const { meter } = meterFor({ maxSpendUsd: 1 });
    const inner = new FauxAdapter([
        withoutUsage(), withoutUsage(0), { ...withoutUsage(), stopReason: "error", errorMessage: "offline" },
    ]);
    const adapter = meteredAdapter(inner, { provider: "stub", meter, prices, runsTools: true });
    await ask(adapter);
    expect(meter.facts()).toEqual({ toolCalls: 0, spendUsd: 0, unpricedCalls: 1 });
    await ask(adapter);
    await ask(adapter);
    expect(meter.facts()).toEqual({ toolCalls: 0, spendUsd: 0, unpricedCalls: 1 });
});
