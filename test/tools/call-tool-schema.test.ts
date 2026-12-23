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
