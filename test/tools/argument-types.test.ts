import { expect, test } from "bun:test";

import { withDeclaredTypes } from "../../src/tools/argument-types.ts";

function converted(property: unknown, value: unknown): unknown {
    return withDeclaredTypes({ type: "object", properties: { value: property } }, { value }).value;
}

const integer = { type: "integer" };
const nothing = { type: "null" };
const line = { type: "object", properties: { sku: { type: "string" }, quantity: integer } };

test.each([
    ["integer", "20", 20],
    ["integer", "-3", -3],
    ["integer", "2.0", "2.0"],
    ["integer", "about 20", "about 20"],
    ["integer", " 20", " 20"],
    ["integer", "020", "020"],
    ["integer", "", ""],
    ["integer", "123456789012345", 123456789012345],
    ["integer", "9007199254740993", "9007199254740993"],
    ["integer", "1e3", "1e3"],
    ["number", "19.50", 19.5],
    ["number", "0.1234567890123456789", "0.1234567890123456789"],
    ["number", "Infinity", "Infinity"],
    ["boolean", "true", true],
    ["boolean", "false", false],
    ["boolean", "True", "True"],
    ["boolean", "1", "1"],
    ["string", "20", "20"],
    ["string", 1042, 1042],
    [["string", "integer"], "20", "20"],
    [["integer", "boolean"], "true", true],
])("@core text for a %j property: %j becomes %j", (type, text, expected) => {
    expect(converted({ type }, text)).toEqual(expected);
});

test.each([
    ["anyOf with null", { anyOf: [integer, nothing], default: null }, "20", 20],
    ["oneOf with null", { oneOf: [nothing, integer] }, "20", 20],
    ["a type list with null", { type: ["integer", "null"] }, "20", 20],
    ["nullable", { type: "integer", nullable: true }, "20", 20],
    ["null itself", { anyOf: [integer, nothing] }, null, null],
    ["the text null", { anyOf: [integer, nothing] }, "null", "null"],
    ["optional text", { anyOf: [{ type: "string" }, nothing] }, "20", "20"],
    ["two real choices", { anyOf: [integer, { type: "string" }, nothing] }, "20", "20"],
    ["an optional list", { anyOf: [{ type: "array", items: integer }, nothing] }, "[\"1\"]", [1]],
])("@core an optional value, %s", (_name, property, value, expected) => {
    expect(converted(property, value)).toEqual(expected);
});

test.each([
    ["a list as text", { type: "array", items: { type: "string" } }, "[\"a\",\"1\"]", ["a", "1"]],
    ["an object as text", line, "{\"sku\":\"1\",\"quantity\":\"2\"}", { sku: "1", quantity: 2 }],
    ["an object where a list belongs", { type: "array" }, "{}", "{}"],
    ["a list where an object belongs", line, "[]", "[]"],
    ["broken JSON", { type: "array" }, "[1", "[1"],
    ["plain text", { type: "array" }, "a, b", "a, b"],
    ["a list where text is allowed", { type: ["array", "string"] }, "[1]", "[1]"],
    ["a number too long to read exactly", { type: "array" }, "[9007199254740993]", "[9007199254740993]"],
    ["long digits inside text", { type: "array" }, "[\"9007199254740993\"]", ["9007199254740993"]],
    ["numbers inside a list", { type: "array", items: integer }, ["1", "x", 3], [1, "x", 3]],
    ["numbers inside a list of objects", { type: "array", items: line }, [{ sku: "7", quantity: "2", other: "3" }], [{ sku: "7", quantity: 2, other: "3" }]],
    ["a list with no item schema", { type: "array" }, ["1"], ["1"]],
])("@core lists and objects: %s", (_name, property, value, expected) => {
    expect(converted(property, value)).toEqual(expected);
});

test("a value is kept when its property is undeclared or its schema cannot be judged", () => {
    const schema = { type: "object", properties: { linked: { $ref: "#/$defs/count" }, mixed: { allOf: [integer] } } };
    const args = { linked: "20", mixed: "20", extra: "20" };
    expect(withDeclaredTypes(schema, args)).toEqual(args);
});
