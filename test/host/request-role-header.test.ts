import { expect, test } from "bun:test";
import { mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { loadVeraConfig, type VeraConfig } from "../../src/config.ts";
import type { AgentUpdate } from "../../src/engine/protocol.ts";
import { attachAgent } from "../../src/host/attached-client.ts";
import { startResidentHost } from "../../src/host/runtime.ts";
import { createConfiguredModelAdapter } from "../../src/providers/configured.ts";
import { createCustomOpenAIAdapter } from "../../src/providers/custom-openai.ts";
import { configuredProviders } from "../../src/providers/registry.ts";
import { sessionTurnRole, type SessionHeader } from "../../src/store/session-store.ts";
import { socketAndLoopbackTest } from "../support/socket-probe.ts";

interface Received {
    readonly header: string | null;
    readonly session: string | null;
    readonly system: string;
    readonly body: string;
}

function sse(delta: object, finish: string): Response {
    const chunk = {
        model: "fake-model",
        choices: [{ index: 0, delta, finish_reason: finish }],
        usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
    };
    return new Response(`data: ${JSON.stringify(chunk)}\n\ndata: [DONE]\n\n`, {
        headers: { "content-type": "text/event-stream" },
    });
}

function callTool(name: string, input: object): Response {
    return sse({
        tool_calls: [{
            index: 0,
            id: `call_${name}`,
            type: "function",
            function: { name, arguments: JSON.stringify(input) },
        }],
    }, "tool_calls");
}

// A turn asks for one tool when its newest message is a prompt that names it.
function reply(body: { messages: { role: string; content: unknown }[]; tools?: unknown }): Response {
    const last = body.messages.at(-1)!;
    const text = JSON.stringify(last.content);
    if (JSON.stringify(body.messages[0]!.content).includes("You review one proposed action")) {
        return sse({ content: '{"outcome":"allow"}' }, "stop");
    }
    if (body.tools !== undefined && last.role === "user") {
        if (text.includes("USE_SUBAGENT")) return callTool("subagent", { description: "CHILD_TASK" });
        if (text.includes("USE_BASH")) return callTool("bash", { command: "python3 -c 'print(1)'" });
    }
    return sse({ content: "OK" }, "stop");
}

async function receiveUntil(
    receive: () => Promise<AgentUpdate>,
    type: AgentUpdate["type"],
): Promise<void> {
    while ((await receive()).type !== type);
}

socketAndLoopbackTest(
    "@core a custom provider is told each request's role and session",
    async () => {
        const root = await realpath(await mkdtemp(join(tmpdir(), "vera-role-header-")));
        const previousHome = process.env.VERA_HOME;
        process.env.VERA_HOME = root;
        const received: Received[] = [];
        const server = Bun.serve({
            port: 0,
            async fetch(request) {
                if (request.method === "GET") return Response.json({ data: [{ id: "fake-model" }] });
                const raw = await request.text();
                const body = JSON.parse(raw);
                const system = body.messages.find((message: { role: string }) => message.role === "system");
                received.push({
                    header: request.headers.get("x-vera-role"),
                    session: request.headers.get("x-session-id"),
                    system: JSON.stringify(system?.content ?? ""),
                    body: raw,
                });
                return reply(body);
            },
        });
        const configPath = join(root, "config.json");
        await writeFile(configPath, JSON.stringify({
            schema_version: 1,
            provider: "fake",
            model: "fake-model",
            approval_mode: "auto",
            providers: {
                fake: {
                    protocol: "openai-chat",
                    credential: "none",
                    base_url: `http://127.0.0.1:${server.port}/v1`,
                },
            },
        }));
        const host = await startResidentHost({
            config: loadVeraConfig({ path: configPath }),
            socketPath: join(root, "host.sock"),
            lockPath: join(root, "host.json"),
            sessionDirectory: join(root, "sessions"),
            eventLogDirectory: join(root, "logs"),
        });
        try {
            const session = await host.registry.create({ id: "lead", workspace: root });
            const client = await attachAgent({
                socketPath: join(root, "host.sock"),
                agentId: session.id,
            });
            try {
                await receiveUntil(() => client.receive(), "history");
                for (const prompt of ["USE_SUBAGENT", "USE_BASH", `filler ${"word ".repeat(4_000)}`, "again"]) {
                    await client.send({ type: "prompt", content: prompt });
                    await receiveUntil(() => client.receive(), "turn_finished");
                }
                const before = received.length;
                await client.send({ type: "compact", requestId: "compact-now" });
                const deadline = Date.now() + 10_000;
                while (received.length === before && Date.now() < deadline) await Bun.sleep(50);
                await Bun.sleep(500);
            } finally {
                await client.detach();
            }
        } finally {
            await host.close();
            server.stop(true);
            if (previousHome === undefined) process.env.VERA_HOME = process.env.VERA_TEST_HOME!;
            else process.env.VERA_HOME = previousHome;
            await rm(root, { recursive: true, force: true });
        }
        const rolesWhere = (matches: (request: Received) => boolean) =>
            new Set(received.filter(matches).map((request) => request.header));
        const title = (request: Received) => request.system.includes("Write a title");
        const classifier = (request: Received) => request.system.includes("You review one proposed action");
        const compaction = (request: Received) => request.system.includes("Write the handover note");
        const turn = (request: Received) => !title(request) && !classifier(request) && !compaction(request);
        const subagent = (request: Received) => turn(request) && !request.body.includes("USE_SUBAGENT");
        const sessionsWhere = (matches: (request: Received) => boolean) =>
            new Set(received.filter(matches).map((request) => request.session));

        expect(sessionsWhere(title)).toEqual(new Set(["lead"]));
        expect(sessionsWhere(classifier)).toEqual(new Set(["lead"]));
        expect(sessionsWhere(compaction)).toEqual(new Set(["lead"]));
        expect(sessionsWhere((request) => turn(request) && !subagent(request))).toEqual(new Set(["lead"]));
        const childSessions = [...sessionsWhere(subagent)];
        expect(childSessions.length).toBe(1);
        expect(childSessions[0]).not.toBeNull();
        expect(childSessions[0]).not.toBe("lead");

        expect(rolesWhere(title)).toEqual(new Set(["chore"]));
        expect(rolesWhere(classifier)).toEqual(new Set(["chore"]));
        expect(rolesWhere(compaction)).toEqual(new Set(["chore"]));
        expect(rolesWhere(subagent)).toEqual(new Set(["worker"]));
        expect(rolesWhere((request) => turn(request) && !subagent(request))).toEqual(new Set(["lead"]));
    },
    30_000,
);

test("@core a shipped provider is not told the request role or session", async () => {
    const shipped = configuredProviders(undefined).filter(
        (provider) => provider.protocol === "openai-chat"
            && provider.behaviorId === undefined
            && provider.credential !== "oauth",
    );
    expect(shipped.length).toBeGreaterThan(0);
    for (const provider of shipped) {
        const sent: Headers[] = [];
        const adapter = createConfiguredModelAdapter(
            { schema_version: 1, provider: provider.id, model: "fake-model" } as VeraConfig,
            {
                env: provider.envVar === undefined ? {} : { [provider.envVar]: "test-key" },
                fetch: async (_input, init) => {
                    sent.push(new Headers(init?.headers));
                    return sse({ content: "OK" }, "stop");
                },
            },
        );
        for await (const _event of adapter.stream({
            requestRole: "chore",
            sessionId: "session-1",
            model: "fake-model",
            messages: [{ role: "user", content: [{ type: "text", text: "hi" }] }],
            signal: new AbortController().signal,
        }));
        expect(sent.length).toBeGreaterThan(0);
        expect(sent.filter((headers) => headers.has("x-vera-role"))).toEqual([]);
        expect(sent.filter((headers) => headers.has("x-session-id"))).toEqual([]);
    }
});

test("@core x-session-id is sent once, and not at all without a session", async () => {
    const cases = [
        { affinity: "X-Session-Id", ids: { cacheKey: "s1" }, expected: "s1" },
        { affinity: "X-Session-Id", ids: { sessionId: "s2" }, expected: "s2" },
        { affinity: "x-affinity", ids: { cacheKey: "s3" }, expected: "s3" },
        { affinity: "x-session-id", ids: {}, expected: null },
    ];
    for (const { affinity, ids, expected } of cases) {
        const sent: Headers[] = [];
        const adapter = createCustomOpenAIAdapter({
            provider: "fake",
            baseUrl: "http://fake.invalid/v1",
            sendVeraHeaders: true,
            cache: { mode: "key", usage: [], affinity_header: affinity },
            fetch: async (_input, init) => {
                sent.push(new Headers(init?.headers));
                return sse({ content: "OK" }, "stop");
            },
        });
        for await (const _event of adapter.stream({
            ...ids,
            model: "fake-model",
            messages: [{ role: "user", content: [{ type: "text", text: "hi" }] }],
            signal: new AbortController().signal,
        }));
        expect(sent[0]!.get("x-session-id")).toBe(expected);
    }
});

test("a project thread is a worker and a project coordinator is a lead", () => {
    const header = (fields: object) => fields as SessionHeader;
    expect(sessionTurnRole(header({ projectRole: "thread" }))).toBe("worker");
    expect(sessionTurnRole(header({ projectRole: "coordinator" }))).toBe("lead");
});
