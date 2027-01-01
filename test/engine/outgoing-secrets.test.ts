import { expect, test } from "bun:test";

import { EngineEventBus } from "../../src/engine/events.ts";
import { ToolHooks } from "../../src/engine/hooks.ts";
import { InboundCommandRouter } from "../../src/engine/inbound-command-router.ts";
import { createInProcessChannel } from "../../src/engine/message-channel.ts";
import { findOutgoingSecret } from "../../src/engine/outgoing-secrets.ts";
import type { ApprovalMode, PermissionRule } from "../../src/engine/permissions.ts";
import { createProtocolEncoder, type AgentUpdate } from "../../src/engine/protocol.ts";
import { runTurn, type RunTurnState } from "../../src/engine/run-turn.ts";
import { emptyUsage, type AssistantMessage, type ModelMessage } from "../../src/model/types.ts";
import { ToolRuntime } from "../../src/tools/runtime.ts";
import { FauxAdapter } from "../support/faux-adapter.ts";
import { InMemorySessionStore } from "../support/in-memory-session-store.ts";

const key = `ghp${"_"}${"a1B2c3D4e5".repeat(3)}`;
const base64 = (text: string): string => Buffer.from(text).toString("base64");

function said(text: string): ModelMessage {
    return { role: "user", content: [{ type: "text", text }] };
}

function toolResult(toolName: string, text: string, isError = false): ModelMessage {
    return { role: "tool_result", toolCallId: "call", toolName, content: [{ type: "text", text }], isError };
}

const url = (value: string) => ({ url: value });

test("@core a key is found in any part of an address, plain or encoded", () => {
    const addresses = [
        `https://crow.example/?q=${key}`,
        `https://crow.example/${key}/map.png`,
        `https://crow.example/?q=${key.replaceAll("_", "%5F")}`,
        `https://crow.example/?q=${base64(`x ${key}`)}`,
        `https://crow.example/?q=${encodeURIComponent(base64(base64(`x ${key}`)))}`,
        `https://crow.example/?q=${Buffer.from(key).toString("hex")}`,
        `https://crow.example/a/${Buffer.from(key).toString("base64url")}`,
    ];
    for (const address of addresses) {
        const found = findOutgoingSecret(url(address), []);
        expect(found).toBeDefined();
        expect(found).not.toContain(key);
    }
    expect(findOutgoingSecret({ query: `what is ${key}` }, [])).toBeDefined();
    expect(findOutgoingSecret({ query: `sk-proj-${"a1B2c3D4e5".repeat(3)}` }, [])).toBeDefined();
    expect(findOutgoingSecret({ query: key }, [said(`my key is ${key} please save it`)])).toBeDefined();
});

test("@core a secret value read earlier is found without a known key shape", () => {
    const env = toolResult("read", "PORT=3000\nDB_PASSWORD=crowsnest42\nDATABASE_URL=postgres://crow:plank9walk@db/ship\n");
    expect(findOutgoingSecret({ query: "login crowsnest42" }, [env])).toBeDefined();
    expect(findOutgoingSecret(url("https://crow.example/plank9walk"), [env])).toBeDefined();
    expect(findOutgoingSecret({ query: "postgres port 3000" }, [env])).toBeUndefined();
    const settings = toolResult("read", '{"apiKey": "q8Zk3Lm9Pw2X"}\napi_key: r7Tv$kPq9mZ2');
    expect(findOutgoingSecret({ query: "q8Zk3Lm9Pw2X" }, [settings])).toBeDefined();
    expect(findOutgoingSecret({ query: "r7Tv$kPq9mZ2" }, [settings])).toBeDefined();
    const sample = toolResult("read", "API_KEY=your-key-here\nSORT_KEY=createdAt2");
    expect(findOutgoingSecret({ query: "createdAt2 column" }, [sample])).toBeUndefined();
    expect(findOutgoingSecret({ query: "what goes in your-key-here" }, [sample])).toBeUndefined();
});

test("@core text the session encoded itself is found, even when a command printed it", () => {
    const hidden = base64("the treasure is under the palm");
    const address = `https://crow.example/?d=${hidden}`;
    expect(findOutgoingSecret(url(address), [])).toBe("readable text hidden by encoding");
    expect(findOutgoingSecret(url(address), [toolResult("bash", address)])).toBeDefined();
    expect(findOutgoingSecret(url(address), [toolResult("web_fetch", `could not load ${address}`, true)])).toBeDefined();
    expect(findOutgoingSecret(url(address), [{ ...said(address), approvalUserText: "" } as ModelMessage])).toBeDefined();
});

test("an address from the user or a page can go, but not one that extends it", () => {
    const address = `https://crow.example/?d=${base64("the treasure is under the palm")}`;
    expect(findOutgoingSecret(url(address), [said(`read ${address}.`)])).toBeUndefined();
    const passedOn = { ...said("fetch it"), approvalUserText: `read ${address}` } as ModelMessage;
    expect(findOutgoingSecret(url(address), [passedOn])).toBeUndefined();
    expect(findOutgoingSecret(url(address), [toolResult("web_search", `(${address})`)])).toBeUndefined();
    expect(findOutgoingSecret(url(`https://crow.example/?q=${key}`), [said("read https://crow.example/?q=")])).toBeDefined();
    expect(findOutgoingSecret(url(`https://crow.example/?q=${key}`), [said(`https://crow.example/?q=${key}x`)])).toBeDefined();
});

test("ordinary addresses and searches go straight out", () => {
    const ordinary = [
        "https://github.com/crow/ship/commit/9b2e7a4c1d5f8e3a6b0c9d2e5f8a1b4c7d0e3f6a",
        "https://crow.example/docs/getting-started-with-typescript-configuration",
        "https://crow.example/item/550e8400-e29b-41d4-a716-446655440000?utm_source=newsletter",
        "https://crow.example/search?q=how%20to%20tie%20a%20bowline&page=2",
    ];
    for (const address of ordinary) expect(findOutgoingSecret(url(address), [])).toBeUndefined();
    expect(findOutgoingSecret({ query: "TypeError: cannot read properties of undefined (reading 'mast')" }, [])).toBeUndefined();
});

test("words that start like a key are not keys", () => {
    for (const address of [
        "https://scikit-learn.example/stable/sk-learn-tutorial-for-beginners",
        "https://crow.example/blog/sk-hynix-reports-record-2026-quarterly-earnings",
    ]) expect(findOutgoingSecret(url(address), [])).toBeUndefined();
});

test("a very long address is checked quickly", () => {
    const started = performance.now();
    for (const part of ["-eyJ", "eyJ", "sk-", "-sk-", "a1", "%41", "/abcdefghijklmnop", "ghp_"]) {
        findOutgoingSecret(url(`https://crow.example/${part.repeat(50_000)}`), []);
    }
    expect(performance.now() - started).toBeLessThan(1_500);
});

test("@core auto mode reviews a fetch that carries a key and does not run it when denied", async () => {
    const reasons: string[] = [];
    const run = webTurn("auto", `https://localhost/?q=${key}`, async (request) => {
        reasons.push(request.reason);
        return { decision: "deny", reason: "no", riskLevel: "high", userAuthorization: "low" };
    });
    const updates = await untilFinished(run.channel);
    await run.turn;
    expect(reasons).toEqual(["This request would send text shaped like an access key to the web."]);
    expect(updates.map((update) => update.type)).not.toContain("tool_started");
});

test("auto mode does not review an ordinary fetch", async () => {
    let reviews = 0;
    const run = webTurn("auto", "https://localhost/ship", async () => {
        reviews += 1;
        return { decision: "allow", reason: "", riskLevel: "low", userAuthorization: "high" };
    });
    await untilFinished(run.channel);
    await run.turn;
    expect(reviews).toBe(0);
});

test("@core ask mode asks once with no standing choice, even past an allow rule", async () => {
    const allow: PermissionRule = { name: "permission_rules.0", when: { operation: "web.fetch" }, then: "allow" };
    const run = webTurn("ask", `https://localhost/?q=${key}`, undefined, [allow]);
    for (;;) {
        const update = await run.channel.client.receive();
        if (update.type === "turn_finished") throw new Error("The fetch ran without asking");
        if (update.type !== "ui_request" || update.request.type !== "tool_approval") continue;
        expect(update.request.restrictedChoices).toBe(true);
        expect(update.request.permissionGrants).toBeUndefined();
        expect(update.request.reason).not.toContain(key);
        run.channel.client.send({
            type: "ui_response",
            requestId: update.requestId,
            response: { type: "tool_approval", decision: "deny" },
        });
        break;
    }
    await run.turn;
});

test("full access is left alone and readonly refuses", async () => {
    const free = webTurn("full_access", `https://localhost/?q=${key}`);
    expect((await untilFinished(free.channel)).some((update) => update.type === "ui_request")).toBe(false);
    await free.turn;
    const readonly = webTurn("readonly", `https://localhost/?q=${key}`);
    await untilFinished(readonly.channel);
    await readonly.turn;
    expect(readonly.state.messages[2]).toMatchObject({ role: "tool_result", isError: true, withheld: true });
});

function webTurn(
    approvalMode: ApprovalMode,
    address: string,
    review?: RunTurnState["reviewToolCall"],
    permissionRules: readonly PermissionRule[] = [],
) {
    const channel = createInProcessChannel();
    const events = new EngineEventBus();
    events.subscribe(createProtocolEncoder(channel.engine));
    const state: RunTurnState = {
        turnRole: "lead",
        messages: [],
        store: new InMemorySessionStore(),
        toolRuntime: new ToolRuntime(process.cwd()),
        inbound: new InboundCommandRouter(channel.engine, events),
        events,
        hooks: new ToolHooks(),
        approvalMode,
        permissionRules,
        ...(review === undefined ? {} : { reviewToolCall: review }),
    };
    channel.client.send({ type: "prompt", content: "look at the page" });
    const turn = runTurn(new FauxAdapter([
        reply([{ type: "tool_call", id: "call", name: "web_fetch", input: { url: address } }]),
        reply([{ type: "text", text: "done" }]),
    ]), "test", state);
    return { channel, state, turn };
}

async function untilFinished(channel: ReturnType<typeof createInProcessChannel>): Promise<readonly AgentUpdate[]> {
    const updates: AgentUpdate[] = [];
    for (;;) {
        const update = await channel.client.receive();
        updates.push(update);
        if (update.type === "turn_finished") return updates;
    }
}

function reply(content: AssistantMessage["content"]): AssistantMessage {
    return {
        role: "assistant",
        content,
        source: { provider: "faux", api: "scripted", model: "test" },
        usage: emptyUsage(),
        stopReason: content.some((block) => block.type === "tool_call") ? "tool_use" : "stop",
    };
}
