import { expect, test } from "bun:test";

import type { EngineEvent } from "../../src/engine/events.ts";
import { ResidentAgent } from "../../src/host/resident-agent.ts";

type Client = ReturnType<ResidentAgent["attach"]>;

async function nextOfType(client: Client, type: string): Promise<Record<string, unknown>> {
    for (let attempt = 0; attempt < 50; attempt += 1) {
        const update = await client.receive() as unknown as Record<string, unknown>;
        if (update.type === type) return update;
    }
    throw new Error(`no ${type} update arrived`);
}

async function receivePrompt(agent: ResidentAgent): Promise<void> {
    expect((await agent.engine.receive()).type).toBe("prompt");
}

test("a single prompt's turn_finished names its requestId on the attachment", async () => {
    const agent = new ResidentAgent("ids-single", "/work/ids");
    const client = agent.attach();
    try {
        client.send({ type: "prompt", content: "Find the map.", requestId: "r1" });
        await receivePrompt(agent);
        agent.engine.send({ type: "user_prompt", content: "Find the map.", seq: 1 });
        agent.engine.send({ type: "turn_finished", seq: 2 });
        expect(await nextOfType(client, "turn_finished")).toMatchObject({ requestId: "r1" });
    } finally {
        client.detach();
        agent.close();
    }
});

test("two joined prompts list the second requestId in joinedRequestIds", async () => {
    const agent = new ResidentAgent("ids-joined", "/work/ids");
    const client = agent.attach();
    try {
        client.send({ type: "prompt", content: "first", requestId: "r1" });
        await receivePrompt(agent);
        agent.engine.send({ type: "user_prompt", content: "first", seq: 1 });
        client.send({ type: "prompt", content: "second", requestId: "r2" });
        await receivePrompt(agent);
        agent.engine.send({ type: "user_prompt", content: "second", seq: 2 });
        agent.engine.send({ type: "turn_finished", seq: 3 });
        expect(await nextOfType(client, "turn_finished")).toMatchObject({ requestId: "r1", joinedRequestIds: ["r2"] });
    } finally {
        client.detach();
        agent.close();
    }
});

test("a rejected admission does not claim the next prompt with the same text", async () => {
    const agent = new ResidentAgent("ids-rejected", "/work/ids");
    const client = agent.attach();
    try {
        client.send({ type: "prompt", content: "same", requestId: "r1" });
        await receivePrompt(agent);
        agent.engine.send({ type: "prompt_admission", requestId: "r1", content: "same", status: "rejected", seq: 1 });
        client.send({ type: "prompt", content: "same", requestId: "r2" });
        await receivePrompt(agent);
        agent.engine.send({ type: "user_prompt", content: "same", seq: 2 });
        agent.engine.send({ type: "turn_finished", seq: 3 });
        expect(await nextOfType(client, "turn_finished")).toMatchObject({ requestId: "r2" });
    } finally {
        client.detach();
        agent.close();
    }
});

test("a delivery turn ends without a requestId and leaves a waiting prompt for its own turn", async () => {
    const agent = new ResidentAgent("ids-delivery", "/work/ids");
    const client = agent.attach();
    try {
        client.send({ type: "prompt", content: "queued", requestId: "r1" });
        await receivePrompt(agent);
        agent.observeEngineEvent({ type: "delivery_turn_started" } as unknown as EngineEvent);
        agent.engine.send({ type: "turn_finished", seq: 1 });
        expect(await nextOfType(client, "turn_finished")).not.toHaveProperty("requestId");
        agent.engine.send({ type: "user_prompt", content: "queued", seq: 2 });
        agent.engine.send({ type: "turn_finished", seq: 3 });
        expect(await nextOfType(client, "turn_finished")).toMatchObject({ requestId: "r1" });
    } finally {
        client.detach();
        agent.close();
    }
});

test("a halt keeps the running turn's requestId and later prompts name their own turns", async () => {
    const agent = new ResidentAgent("ids-halt", "/work/ids");
    const client = agent.attach();
    try {
        client.send({ type: "prompt", content: "running", requestId: "r1" });
        await receivePrompt(agent);
        agent.engine.send({ type: "user_prompt", content: "running", seq: 1 });
        agent.noteRouterHalted(false);
        agent.engine.send({ type: "turn_finished", seq: 2 });
        expect(await nextOfType(client, "turn_finished")).toMatchObject({ requestId: "r1" });
        agent.noteRouterCleared();
        client.send({ type: "prompt", content: "after", requestId: "r3" });
        await receivePrompt(agent);
        agent.engine.send({ type: "user_prompt", content: "after", seq: 3 });
        agent.engine.send({ type: "turn_finished", seq: 4 });
        expect(await nextOfType(client, "turn_finished")).toMatchObject({ requestId: "r3" });
    } finally {
        client.detach();
        agent.close();
    }
});
