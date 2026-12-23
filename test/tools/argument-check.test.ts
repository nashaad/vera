import { expect, test } from "bun:test";

import { withDeclaredTypes } from "../../src/tools/argument-check.ts";

test.each([
    ["integer", "20", 20],
    ["integer", "-3", -3],
    ["integer", "2.0", "2.0"],
    ["integer", "about 20", "about 20"],
    ["integer", " 20", " 20"],
    ["integer", "020", "020"],
    ["integer", "", ""],
    ["integer", "9007199254740993", "9007199254740993"],
    ["integer", "1e3", "1e3"],
    ["number", "19.50", 19.5],
    ["number", "Infinity", "Infinity"],
    ["boolean", "true", true],
    ["boolean", "false", false],
    ["boolean", "True", "True"],
    ["boolean", "1", "1"],
    ["string", "20", "20"],
    [["string", "integer"], "20", "20"],
    [["integer", "boolean"], "true", true],
    ["array", "[1]", "[1]"],
])("@core text for a %j property: %j becomes %j", (type, text, expected) => {
    const schema = { type: "object", properties: { value: { type } } };
    expect(withDeclaredTypes(schema, { value: text })).toEqual({ value: expected });
});

test("text is kept when the property is undeclared or its schema cannot be judged", () => {
    const schema = { type: "object", properties: { either: { anyOf: [{ type: "integer" }, { type: "string" }] } } };
    const args = { either: "20", extra: "20" };
    expect(withDeclaredTypes(schema, args)).toEqual(args);
});
