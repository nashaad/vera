import { expect, test } from "bun:test";

import { CALL_TOOL, onDemandTurn } from "../../src/tools/on-demand.ts";

test("@core call_tool declares that its arguments accept any fields", () => {
    const tool = { name: "get_order", description: "Read an order.", inputSchema: { type: "object" } };
    const turn = onDemandTurn([tool], new Map([[tool.name, "mcp:orders"]]), undefined);
    const definition = turn?.loaders.find((loader) => loader.definition.name === CALL_TOOL)?.definition;

    expect(definition?.inputSchema).toEqual({
        type: "object",
        properties: { name: { type: "string" }, arguments: { type: "object", additionalProperties: true } },
        required: ["name", "arguments"],
        additionalProperties: false,
    });
});

test("@core arguments past the reading limit run unconverted, and shorter ones are still refused", () => {
    const inputSchema = { type: "object", properties: { ids: { type: "array", items: { type: "integer" } } } };
    const tool = { name: "get_orders", description: "Read orders.", inputSchema };
    const turn = onDemandTurn([tool], new Map([[tool.name, "mcp:orders"]]), undefined)!;
    const attempt = (ids: string) => {
        const written = {
            type: "tool_call" as const, id: "1", name: CALL_TOOL, input: { name: tool.name, arguments: { ids } },
        };
        const call = turn.typed({ ...written, name: tool.name, input: { ids } });
        return { ids: call.input.ids, refusal: turn.refusal(written, call) };
    };

    const long = JSON.stringify(Array(60_000).fill(1));
    expect(attempt(long)).toEqual({ ids: long, refusal: undefined });
    expect(attempt("[1,2]")).toEqual({ ids: [1, 2], refusal: undefined });
    expect(attempt("some").refusal).toContain("ids must be array");
});
