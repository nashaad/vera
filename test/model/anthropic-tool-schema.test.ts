import { expect, test } from "bun:test";

import type { ArcExtensionApi } from "../../src/core-extensions/arc/extension.ts";
import { register as registerGet } from "../../src/core-extensions/arc/get.ts";
import { register as registerTransition } from "../../src/core-extensions/arc/transition.ts";
import { register as registerUpdate } from "../../src/core-extensions/arc/update.ts";
import type { ModelTool } from "../../src/model/types.ts";
import { createCustomAnthropicAdapter } from "../../src/providers/custom-anthropic.ts";

const COMBINATORS = ["allOf", "anyOf", "oneOf"] as const;

async function anthropicTools(tools: readonly ModelTool[]): Promise<Record<string, unknown>[]> {
    let body: Record<string, unknown> | undefined;
    const adapter = createCustomAnthropicAdapter({
        provider: "stub",
        baseUrl: "http://stub.invalid/v1",
        fetch: async (_input, init) => {
            body = JSON.parse(String(init?.body)) as Record<string, unknown>;
            return anthropicStream([
                { type: "message_start", message: { model: "crow", usage: { input_tokens: 1 } } },
                { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } },
                { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "ok" } },
                { type: "message_delta", delta: { stop_reason: "end_turn" }, usage: { output_tokens: 1 } },
            ]);
        },
    });
    await adapter.stream({ model: "crow", messages: [], tools }).result();
    if (body === undefined) throw new Error("no Anthropic request was sent");
    return body.tools as Record<string, unknown>[];
}

function anthropicStream(events: readonly Record<string, unknown>[]): Response {
    return new Response(events.map((event) =>
        `event: ${String(event.type)}\ndata: ${JSON.stringify(event)}\n\n`
    ).join(""), { headers: { "content-type": "text/event-stream" } });
}

test("top-level combinators are removed and the rest of the schema is intact", async () => {
    const parameters = {
        type: "object",
        properties: { ref: { type: "string" } },
        required: ["ref"],
        additionalProperties: false,
        allOf: [{ then: { required: ["body_version"] } }],
        anyOf: [{ required: ["ref"] }],
        oneOf: [{ required: ["ref"] }],
    };
    const [tool] = await anthropicTools([{
        name: "arc_task_get",
        description: "Read a task.",
        inputSchema: parameters,
    }]);
    const schema = tool?.input_schema as Record<string, unknown>;
    expect(schema).toEqual({
        type: "object",
        properties: { ref: { type: "string" } },
        required: ["ref"],
        additionalProperties: false,
    });
    for (const combinator of COMBINATORS) {
        expect(schema).not.toHaveProperty(combinator);
    }
});

test("a nested combinator inside a property is kept", async () => {
    const [tool] = await anthropicTools([{
        name: "pick",
        description: "Pick a value.",
        inputSchema: {
            type: "object",
            properties: {
                value: { anyOf: [{ type: "string" }, { type: "number" }] },
            },
            oneOf: [{ required: ["value"] }],
        },
    }]);
    const schema = tool?.input_schema as Record<string, unknown>;
    expect(schema).not.toHaveProperty("oneOf");
    expect((schema.properties as Record<string, unknown>).value).toEqual({
        anyOf: [{ type: "string" }, { type: "number" }],
    });
});

test("a schema without a top-level combinator is sent unchanged", async () => {
    const parameters = {
        type: "object",
        properties: {
            query: { type: "string" },
            limit: { type: "integer", minimum: 1 },
        },
        required: ["query"],
        additionalProperties: false,
    };
    const [tool] = await anthropicTools([{
        name: "search",
        description: "Search.",
        inputSchema: parameters,
    }]);
    expect(tool?.input_schema).toEqual(parameters);
    expect(JSON.stringify(tool?.input_schema)).toBe(JSON.stringify(parameters));
});

test("the real Arc tools send no top-level combinator", async () => {
    const tools = arcTools([
        registerGet,
        registerUpdate,
        registerTransition,
    ]);
    expect(tools.map((tool) => tool.name).sort()).toEqual([
        "arc_task_get",
        "arc_task_transition",
        "arc_task_update",
    ]);
    for (const tool of await anthropicTools(tools)) {
        const schema = tool.input_schema as Record<string, unknown>;
        for (const combinator of COMBINATORS) {
            expect(schema).not.toHaveProperty(combinator);
        }
        expect(schema.type).toBe("object");
        expect(schema.properties).toBeDefined();
    }
});

function arcTools(
    registers: readonly ((vera: ArcExtensionApi) => void)[],
): ModelTool[] {
    const tools: ModelTool[] = [];
    const vera = {
        tools: {
            register: (tool: ModelTool) => {
                tools.push({
                    name: tool.name,
                    description: tool.description,
                    inputSchema: tool.inputSchema,
                });
            },
        },
    } as unknown as ArcExtensionApi;
    for (const register of registers) register(vera);
    return tools;
}
