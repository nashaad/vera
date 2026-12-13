import { expect, test } from "bun:test";

import type { EngineEvent } from "../../src/engine/events.ts";
import type { ClientCommand } from "../../src/engine/protocol.ts";
import type { AttachmentFactFilter } from "../../src/host/attachment-update-queue.ts";
import { parseAttachedClientMessage, type HostPromptCommand } from "../../src/host/protocol.ts";
import { ResidentAgent } from "../../src/host/resident-agent.ts";

const SCHEMA = { type: "object", properties: { gold: { type: "integer" } }, required: ["gold"] };
const FACTS: AttachmentFactFilter = {
    turnResult: true, toolCallIds: false, toolTruncation: false, subagentName: false, unattended: false, outputSchema: true, limits: false,
};

type Client = ReturnType<ResidentAgent["attach"]>;

function prompt(outputSchema: Record<string, unknown>): HostPromptCommand {
    return { type: "prompt", content: "Count the gold.", requestId: "r1", outputSchema };
}

async function nextOfType(client: Client, type: string): Promise<Record<string, unknown>> {
    for (let attempt = 0; attempt < 50; attempt += 1) {
        const update = await client.receive() as unknown as Record<string, unknown>;
        if (update.type === type) return update;
    }
    throw new Error(`no ${type} update arrived`);
}

async function runTurn(command: ClientCommand, text: string, outcome?: "error" | "aborted"): Promise<Record<string, unknown>[]> {
    const agent = new ResidentAgent("output-schema", "/work/gold");
    const asking = agent.attach(0, undefined, { facts: FACTS });
    const plain = agent.attach(0, undefined, { facts: { ...FACTS, outputSchema: false } });
    try {
        asking.send(command);
        expect(await agent.engine.receive()).not.toHaveProperty("outputSchema");
        agent.engine.send({ type: "user_prompt", content: "Count the gold.", seq: 1 });
        agent.observeEngineEvent({
            type: "turn_finished",
            message: { role: "assistant", content: [{ type: "text", text }] },
        } as unknown as EngineEvent);
        agent.engine.send({ type: "turn_finished", seq: 2, ...(outcome === undefined ? {} : { outcome }) });
        return [await nextOfType(asking, "turn_finished"), await nextOfType(plain, "turn_finished")];
    } finally {
        asking.detach();
        plain.detach();
        agent.close();
    }
}

test("a completed turn carries the parsed output to the attachment that negotiated it", async () => {
    const [asking, plain] = await runTurn(prompt(SCHEMA), '{"gold":3}');
    expect(asking).toEqual({ type: "turn_finished", seq: 2, finalText: '{"gold":3}', requestId: "r1", output: { gold: 3 } });
    expect(plain).toEqual({ type: "turn_finished", seq: 2, finalText: '{"gold":3}', requestId: "r1" });
});

test("a final text that does not fit carries outputError and keeps the turn completed", async () => {
    const [asking, plain] = await runTurn(prompt(SCHEMA), '{"silver":3}');
    expect(asking).toMatchObject({ finalText: '{"silver":3}', outputError: "output.gold is missing" });
    expect(asking).not.toHaveProperty("output");
    expect(asking).not.toHaveProperty("outcome");
    expect(plain).not.toHaveProperty("outputError");
});

test("a failed or aborted turn, and a prompt without a schema, carry neither field", async () => {
    for (const turn of [
        await runTurn(prompt(SCHEMA), '{"gold":3}', "error"),
        await runTurn(prompt(SCHEMA), '{"gold":3}', "aborted"),
        await runTurn({ type: "prompt", content: "Count the gold." }, '{"gold":3}'),
    ]) {
        expect(turn[0]).not.toHaveProperty("output");
        expect(turn[0]).not.toHaveProperty("outputError");
    }
});

test("an unusable schema or a missing capability rejects the prompt before the engine sees it", async () => {
    const agent = new ResidentAgent("output-schema-refused", "/work/gold");
    const asking = agent.attach(0, undefined, { facts: FACTS });
    const plain = agent.attach(0, undefined, { facts: { ...FACTS, outputSchema: false } });
    try {
        asking.send(prompt({ pattern: "x" }));
        expect(await nextOfType(asking, "prompt_rejected")).toEqual({
            type: "prompt_rejected", requestId: "r1",
            reason: "outputSchema cannot be used: #/pattern is not a supported keyword",
        });
        plain.send(prompt(SCHEMA));
        expect(await nextOfType(plain, "prompt_rejected")).toMatchObject({
            reason: "outputSchema needs the agent.output-schema.v1 capability",
        });
        asking.send({ type: "prompt", content: "next" });
        expect(await agent.engine.receive()).toMatchObject({ type: "prompt", content: "next" });
    } finally {
        asking.detach();
        plain.detach();
        agent.close();
    }
});

test("the wire keeps an object schema and refuses any other value", () => {
    const line = (outputSchema: unknown) => JSON.stringify({ type: "prompt", content: "x", outputSchema });
    expect(parseAttachedClientMessage(line(SCHEMA))).toEqual({ type: "prompt", content: "x", outputSchema: SCHEMA });
    for (const bad of [null, true, "x", []]) expect(parseAttachedClientMessage(line(bad))).toBeUndefined();
});
