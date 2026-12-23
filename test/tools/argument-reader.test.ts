import { expect, test } from "bun:test";

import { readArguments } from "../../src/tools/argument-reader.ts";

const convert = { convertText: true };
const check = { convertText: false };

function objectSchema(properties: Record<string, unknown>, required: string[] = []) {
    return { type: "object", properties, required };
}

function valueOf(property: unknown, value: unknown, options = convert): unknown {
    return (readArguments(objectSchema({ value: property }), { value }, options).values as { value: unknown }).value;
}

function problemOf(schema: unknown, args: unknown, options = check): string | undefined {
    return readArguments(schema, args, options).problem;
}

const integer = { type: "integer" };
const nothing = { type: "null" };
const line = objectSchema({ sku: { type: "string" }, quantity: integer }, ["sku", "quantity"]);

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
    expect(valueOf({ type }, text)).toEqual(expected);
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
    expect(valueOf(property, value)).toEqual(expected);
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
    expect(valueOf(property, value)).toEqual(expected);
});

test("a value is kept when its property is undeclared or its schema cannot be judged", () => {
    const schema = objectSchema({ linked: { $ref: "#/$defs/count" }, mixed: { allOf: [{ not: {} }] } });
    const args = { linked: "20", mixed: "20", extra: "20" };
    expect(readArguments(schema, args, convert)).toEqual({ values: args });
});

test("a text value that matches a type the reader does not know is let through", () => {
    expect(valueOf({ type: ["integer", "mystery"] }, "about")).toBe("about");
    expect(problemOf(objectSchema({ value: { type: "mystery" } }, ["value"]), { value: 1 })).toBeUndefined();
});

test.each([
    ["top-level missing", objectSchema({ title: { type: "string" }, project: { type: "string" } }, ["title", "project"]), {}, "missing title, project"],
    ["nested missing", objectSchema({ items: { type: "array", items: line } }), { items: [{ sku: "a" }, { sku: "b", quantity: 1 }, { sku: "c" }] }, "missing items[0].quantity"],
    ["integer type", objectSchema({ count: integer }), { count: "about 2" }, "count must be integer"],
    ["nullable text type", objectSchema({ note: { type: ["string", "null"] } }, ["note"]), { note: 5 }, "note must be string or null"],
    ["nested type", objectSchema({ items: { type: "array", items: line } }), { items: [{ sku: "a", quantity: "x" }] }, "items[0].quantity must be integer"],
    ["required null", objectSchema({ title: { type: "string" } }, ["title"]), { title: null }, "title must be string"],
    ["arguments not an object", objectSchema({}), "not json", "arguments must be an object"],
    ["an array of arguments", objectSchema({}), [1], "arguments must be an object"],
    ["enum text", objectSchema({ priority: { enum: ["low", "high"] } }), { priority: "urgent" }, `priority must be one of "low", "high"`],
    ["enum of many values", objectSchema({ code: { enum: Array.from({ length: 12 }, (_v, index) => `c${index}`) } }), { code: "x" }, `code must be one of "c0", "c1", "c2", "c3", "c4", "c5", "c6", "c7", "c8", "c9", ...`],
    ["const", objectSchema({ kind: { const: "x" } }), { kind: "y" }, `kind must be "x"`],
])("@core a call with %s is refused: %s", (_name, schema, args, reason) => {
    expect(problemOf(schema, args)).toBe(reason);
});

test("the enum list is cut at 200 characters", () => {
    const long = Array.from({ length: 10 }, (_v, index) => "x".repeat(40) + index);
    const message = problemOf(objectSchema({ code: { enum: long } }), { code: "" });
    expect(message!.length).toBeLessThanOrEqual("code must be one of ...".length + 200);
});

test("an enum of integers accepts text that converts to one", () => {
    const schema = objectSchema({ level: { type: "integer", enum: [1, 2] } });
    expect(readArguments(schema, { level: "2" }, convert)).toEqual({ values: { level: 2 } });
    expect(readArguments(schema, { level: "3" }, convert).problem).toBe("level must be one of 1, 2");
});

test("enum and const compare deeply", () => {
    const schema = objectSchema({ pair: { enum: [[1, { a: "x" }]] } });
    expect(problemOf(schema, { pair: [1, { a: "x" }] })).toBeUndefined();
    expect(problemOf(schema, { pair: [1, { a: "y" }] })).toBeDefined();
});

test("required is checked at every depth, and a missing optional is fine", () => {
    expect(problemOf(objectSchema({ a: objectSchema({ b: { type: "string" } }, ["b"]) }), { a: {} })).toBe("missing a.b");
    expect(problemOf(objectSchema({ a: objectSchema({ b: { type: "string" } }) }), { a: {} })).toBeUndefined();
});

test("a null optional property passes at every depth; a null required one is checked", () => {
    const schema = objectSchema({ a: objectSchema({ b: integer }, []) }, []);
    expect(problemOf(schema, { a: { b: null } })).toBeUndefined();
    const strict = objectSchema({ a: objectSchema({ b: integer }, ["b"]) }, ["a"]);
    expect(problemOf(strict, { a: { b: null } })).toBe("a.b must be integer");
});

test("unknown fields pass even with additionalProperties false", () => {
    const schema = { ...objectSchema({ known: integer }), additionalProperties: false };
    expect(problemOf(schema, { known: 1, extra: "x" })).toBeUndefined();
});

test("additionalProperties as a schema checks the unknown fields", () => {
    const schema = { ...objectSchema({}), additionalProperties: integer };
    expect(problemOf(schema, { extra: "x" })).toBe("extra must be integer");
    expect(readArguments(schema, { extra: "2" }, convert).values).toEqual({ extra: 2 });
});

test("items as a tuple or a boolean is not judged", () => {
    expect(problemOf(objectSchema({ list: { type: "array", items: [integer] } }), { list: ["x"] })).toBeUndefined();
    expect(problemOf(objectSchema({ list: { type: "array", items: true } }), { list: ["x"] })).toBeUndefined();
});

test("$ref resolves against the root, and sibling keywords of $ref are ignored", () => {
    const schema = {
        type: "object",
        $defs: { count: integer },
        properties: { count: { $ref: "#/$defs/count", type: "string" } },
    };
    expect(readArguments(schema, { count: "2" }, convert)).toEqual({ values: { count: 2 } });
    expect(problemOf(schema, { count: "x" })).toBe("count must be integer");
});

test("a $ref that resolves to nothing lets the value through", () => {
    expect(readArguments(objectSchema({ count: { $ref: "#/$defs/missing" } }), { count: "2" }, convert))
        .toEqual({ values: { count: "2" } });
});

test("a recursive tree reads through $ref at each level", () => {
    const schema = {
        $ref: "#/$defs/node",
        $defs: {
            node: objectSchema({ name: { type: "string" }, count: integer, child: { $ref: "#/$defs/node" } }, ["name"]),
        },
    };
    const tree = { name: "a", count: "1", child: { name: "b", child: { name: "c", count: "x" } } };
    expect(readArguments(schema, tree, convert).values).toEqual({
        name: "a", count: 1, child: { name: "b", child: { name: "c", count: "x" } },
    });
    expect(readArguments(schema, tree, convert).problem).toBe("child.child.count must be integer");
});

test("a self-referencing $ref loop ends with the original arguments", () => {
    const schema = {
        $ref: "#/$defs/loop",
        $defs: { loop: { allOf: [{ $ref: "#/$defs/loop" }] } },
    };
    const args = { anything: "1" };
    expect(readArguments(schema, args, convert)).toEqual({ values: args, overLimit: true });
});

test("Pydantic optional: anyOf of a type and null, in a property and nested", () => {
    const schema = {
        ...objectSchema({
            count: { anyOf: [integer, nothing] },
            line: { anyOf: [{ $ref: "#/$defs/line" }, nothing] },
        }, ["count"]),
        $defs: { line },
    };
    expect(problemOf(schema, { count: null })).toBeUndefined();
    expect(readArguments(schema, { count: "4" }, convert).values).toEqual({ count: 4 });
    expect(problemOf(schema, { count: "x" })).toBe("count must be integer");
});

test("an optional object whose fields are wrong reports the field", () => {
    const schema = objectSchema({ line: { anyOf: [line, nothing] } });
    expect(problemOf(schema, { line: { sku: "a" } })).toBe("missing line.quantity");
});

test("two real choices that both fail report that none fits", () => {
    const schema = objectSchema({ count: { anyOf: [integer, { type: "boolean" }] } });
    expect(problemOf(schema, { count: "x" })).toBe("no allowed form fits count");
});

test("allOf wrapping one $ref reads the referenced schema", () => {
    const schema = { $defs: { count: integer }, type: "object", properties: { count: { allOf: [{ $ref: "#/$defs/count" }] } } };
    expect(readArguments(schema, { count: "7" }, convert)).toEqual({ values: { count: 7 } });
    expect(problemOf(schema, { count: "7x" })).toBe("count must be integer");
});

test("allOf feeds each branch's values on, and the first problem wins", () => {
    const schema = objectSchema({ count: { allOf: [integer, { minimum: 1 }, { enum: [1, 2] }] } });
    expect(readArguments(schema, { count: "2" }, convert)).toEqual({ values: { count: 2 } });
    expect(problemOf(schema, { count: "x" })).toBe("count must be integer");
});

test("anyOf of two objects picks the one that fits, and converts when only one fits after conversion", () => {
    const first = objectSchema({ a: integer }, ["a"]);
    const second = objectSchema({ b: { type: "string" } }, ["b"]);
    const schema = objectSchema({ item: { anyOf: [first, second] } });
    expect(readArguments(schema, { item: { b: "x" } }, convert)).toEqual({ values: { item: { b: "x" } } });
    expect(readArguments(schema, { item: { a: "1" } }, convert)).toEqual({ values: { item: { a: 1 } } });
    expect(problemOf(schema, { item: {} })).toBe("no allowed form fits item");
});

test("anyOf with two choices that fit reports no problem and keeps the value", () => {
    const schema = objectSchema({ v: { anyOf: [{ type: ["integer", "mystery"] }, { type: "string" }] } });
    expect(readArguments(schema, { v: "5" }, convert)).toEqual({ values: { v: "5" } });
});

test("a single real choice's problem is reported with its best-effort values", () => {
    const schema = objectSchema({ count: { anyOf: [integer, nothing] } });
    expect(readArguments(schema, { count: "about" }, convert)).toEqual({ values: { count: "about" }, problem: "count must be integer" });
});

test("sibling properties beside anyOf still apply", () => {
    const schema = { type: "object", required: ["id"], properties: { id: integer }, anyOf: [{ required: ["id"] }] };
    expect(problemOf(schema, {})).toBe("missing id");
    expect(readArguments(schema, { id: "3" }, convert).values).toEqual({ id: 3 });
});

test("a malformed schema or a boolean schema lets the value through", () => {
    expect(problemOf(true, { any: 1 })).toBeUndefined();
    expect(problemOf(objectSchema({ count: "integer" }), { count: "x" })).toBeUndefined();
    expect(problemOf(objectSchema({ count: { type: [] } }), { count: "x" })).toBeUndefined();
    expect(problemOf(objectSchema({ count: { anyOf: [] } }), { count: "x" })).toBeUndefined();
});

test("ignored keywords are not judged", () => {
    const schema = objectSchema({
        text: { type: "string", pattern: "^a", minLength: 3, format: "email" },
        count: { type: "integer", minimum: 10, maximum: 1 },
        list: { type: "array", uniqueItems: true, maxItems: 0 },
        other: { not: { type: "string" }, if: { type: "string" }, then: {}, else: {} },
    });
    expect(problemOf(schema, { text: "x", count: 5, list: [1, 1], other: "x" })).toBeUndefined();
});

test("field names like __proto__, constructor and toString are read as plain names", () => {
    const schema = objectSchema({
        __proto__: objectSchema({ n: integer }, ["n"]),
        constructor: { type: "integer" },
        toString: { type: "string" },
    }, ["toString"]);
    const args = JSON.parse("{\"__proto__\":{\"n\":\"3\"},\"constructor\":\"4\",\"toString\":\"s\",\"hasOwnProperty\":\"x\"}") as Record<string, unknown>;
    const { values } = readArguments(schema, args, convert);
    expect(Object.getPrototypeOf(values)).toBe(Object.prototype);
    expect(Object.keys(values as object)).toEqual(["__proto__", "constructor", "toString", "hasOwnProperty"]);
    expect(Object.getOwnPropertyDescriptor(values, "constructor")?.value).toBe(4);
    expect(problemOf(schema, { toString: 5 })).toBe("toString must be string");
    expect(problemOf(objectSchema({ constructor: { type: "constructor" } }), { constructor: "x" })).toBeUndefined();
    expect(problemOf(objectSchema({ __proto__: { type: "string" } }, ["__proto__"]), {})).toBe("missing __proto__");
});

test("a type named after an Object.prototype member is unknown, not checked", () => {
    expect(problemOf(objectSchema({ v: { type: "toString" } }), { v: 1 })).toBeUndefined();
});

test("with convertText false, values are the same arguments and only checked", () => {
    const args = { items: [{ sku: "a", quantity: "2" }] };
    const schema = objectSchema({ items: { type: "array", items: line } });
    const reading = readArguments(schema, args, check);
    expect(reading.values).toBe(args);
    expect(reading.problem).toBe("items[0].quantity must be integer");
});

test("converting never mutates the input", () => {
    const args = { count: "2", items: [{ sku: "a", quantity: "3" }] };
    const schema = objectSchema({ count: integer, items: { type: "array", items: line } });
    const before = JSON.stringify(args);
    readArguments(schema, args, convert);
    expect(JSON.stringify(args)).toBe(before);
});

test("a deep nesting past the depth limit returns the original arguments", () => {
    let nested: unknown = { leaf: "1" };
    let schema: unknown = objectSchema({ leaf: integer });
    for (let level = 0; level < 80; level += 1) {
        nested = { child: nested };
        schema = objectSchema({ child: schema });
    }
    expect(readArguments(schema, nested, convert)).toEqual({ values: nested, overLimit: true });
});

test("a walk past the work limit over a wide argument returns the original arguments quickly", () => {
    const rows = Array.from({ length: 30_000 }, (_v, index) => ({ sku: `s${index}`, quantity: "1" }));
    const schema = objectSchema({ rows: { type: "array", items: line } });
    const started = performance.now();
    const reading = readArguments(schema, { rows }, convert);
    expect(performance.now() - started).toBeLessThan(200);
    expect(reading.values).toEqual({ rows });
});

test("a 1 MB argument of long text reads in under 50 ms and converts its numbers", () => {
    const notes = Array.from({ length: 400 }, (_v, index) => `${index} ${"n".repeat(2_500)}`);
    const rows = notes.map((note) => ({ note, quantity: "3" }));
    const args = { rows };
    const size = JSON.stringify(args).length;
    const schema = objectSchema({ rows: { type: "array", items: objectSchema({ note: { type: "string" }, quantity: integer }, ["note", "quantity"]) } });
    const started = performance.now();
    const reading = readArguments(schema, args, convert);
    const elapsed = performance.now() - started;
    expect(size).toBeGreaterThan(1_000_000);
    expect(elapsed).toBeLessThan(50);
    expect(reading.problem).toBeUndefined();
    expect((reading.values as { rows: { quantity: unknown }[] }).rows[399]!.quantity).toBe(3);
});

test.each([
    ["a field patternProperties may describe", { patternProperties: { "^x-": { type: "string" } }, additionalProperties: { type: "integer" } }, { "x-a": "text" }],
    ["entries before the ones items describes", { properties: { pair: { prefixItems: [{ type: "string" }], items: { type: "integer" } } } }, { pair: ["a", 1] }],
    ["null in a nullable enum", { properties: { level: { type: "string", nullable: true, enum: ["low"] } }, required: ["level"] }, { level: null }],
] as const)("@core %s is let through", (_name, schema, args) => {
    expect(readArguments(schema, args, { convertText: true })).toEqual({ values: args, problem: undefined });
});

test("@core a problem with the whole arguments object is named", () => {
    const schema = { anyOf: [{ required: ["id"] }, { required: ["name"] }] };
    expect(readArguments(schema, {}, { convertText: false }).problem).toBe("no allowed form fits arguments");
});

test("@core a list past the work limit is let through unread", () => {
    const args = { rows: Array.from({ length: 300_000 }, () => "1") };
    const schema = { properties: { rows: { type: "array", items: { type: "integer" } } } };
    expect(readArguments(schema, args, { convertText: true }).values).toBe(args);
});

const pet = (extra: string) => ({
    type: "object",
    properties: { name: { type: "string" }, [extra]: { type: "integer" } },
    required: ["name"],
});

test.each([
    ["a whole number or a decimal", { anyOf: [{ type: "integer" }, { type: "number" }] }, "5", 5],
    ["two objects that both fit", { anyOf: [pet("lives"), pet("age")] }, '{"name":"m"}', { name: "m" }],
    ["a reference to another property", { $ref: "#/properties/from" }, { x: "3" }, { x: 3 }],
] as [string, object, unknown, unknown][])("@core text is converted and accepted: %s", (_name, property, sent, expected) => {
    const from = { type: "object", properties: { x: { type: "integer" } } };
    const schema = { type: "object", properties: { from, value: property } };
    const { values, problem } = readArguments(schema, { value: sent }, { convertText: true });
    expect(problem).toBeUndefined();
    expect(values).toEqual({ value: expected });
    expect(readArguments(schema, values, { convertText: false }).problem).toBeUndefined();
});

test.each([
    ["allOf", { nullable: true, allOf: [{ $ref: "#/$defs/U" }] }],
    ["$ref", { nullable: true, $ref: "#/$defs/U" }],
    ["anyOf", { nullable: true, anyOf: [{ $ref: "#/$defs/U" }] }],
] as [string, object][])("@core nullable beside %s allows null", (_name, u) => {
    const schema = { required: ["u"], properties: { u }, $defs: { U: { type: "object" } } };
    expect(readArguments(schema, { u: null }, { convertText: false }).problem).toBeUndefined();
});

test("@core a nested schema with its own $id is not judged", () => {
    const u = { $id: "https://x.test/u", properties: { v: { $ref: "#/$defs/T" } }, $defs: { T: { type: "string" } } };
    const schema = { properties: { u }, $defs: { T: { type: "integer" } } };
    expect(readArguments(schema, { u: { v: "seven" } }, { convertText: false }).problem).toBeUndefined();
});

test("@core a reading past the work limit says so", () => {
    const schema = { properties: { x: { type: "array", items: { type: "integer" } } } };
    const args = { x: JSON.stringify(Array(60_000).fill(1)) };
    expect(readArguments(schema, args, { convertText: true })).toEqual({ values: args, overLimit: true });
});

test("@core long names and values are cut in a problem", () => {
    const required = Array.from({ length: 1_000 }, (_, index) => `field_${index}`);
    expect(readArguments({ required }, {}, { convertText: false }).problem!.length).toBeLessThan(250);
    const schema = { properties: { kind: { const: "x".repeat(10_000) } } };
    expect(readArguments(schema, { kind: "y" }, { convertText: false }).problem!.length).toBeLessThan(250);
});
