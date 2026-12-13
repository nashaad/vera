import { expect, test } from "bun:test";

import {
    MAX_OUTPUT_SCHEMA_BYTES,
    outputSchemaProblem,
    readOutput,
    type OutputSchema,
} from "../../src/host/output-schema.ts";

const CREW: OutputSchema = {
    type: "object",
    properties: {
        ship: { type: "string", minLength: 1, maxLength: 4 },
        crew: { type: "array", items: { $ref: "#/$defs/sailor" }, minItems: 1, maxItems: 2 },
    },
    required: ["ship", "crew"],
    additionalProperties: false,
    $defs: {
        sailor: {
            type: "object",
            properties: {
                rank: { enum: ["captain", "mate"] },
                age: { type: "integer", minimum: 16, exclusiveMaximum: 90 },
            },
            required: ["rank"],
        },
    },
};

function check(schema: OutputSchema, value: unknown): unknown {
    expect(outputSchemaProblem(schema)).toBeUndefined();
    const result = readOutput(schema, JSON.stringify(value));
    return "outputError" in result ? result.outputError : undefined;
}

test("a value that fits is returned as parsed", () => {
    const value = { ship: "Crow", crew: [{ rank: "captain", age: 40 }] };
    expect(outputSchemaProblem(CREW)).toBeUndefined();
    expect(readOutput(CREW, JSON.stringify(value))).toEqual({ output: value });
    expect(readOutput({ type: "null" }, "null")).toEqual({ output: null });
});

test("a mismatch names the place in the output", () => {
    const captain = { rank: "captain" };
    expect(check(CREW, { ship: "Crow" })).toBe("output.crew is missing");
    expect(check(CREW, { ship: 3, crew: [captain] })).toBe("output.ship must be string, not number");
    expect(check(CREW, { ship: "", crew: [captain] })).toBe("output.ship is shorter than 1 characters");
    expect(check(CREW, { ship: "Crows", crew: [captain] })).toBe("output.ship is longer than 4 characters");
    expect(check(CREW, { ship: "Crow", crew: [] })).toBe("output.crew has fewer than 1 items");
    expect(check(CREW, { ship: "Crow", crew: [captain, captain, captain] })).toBe("output.crew has more than 2 items");
    expect(check(CREW, { ship: "Crow", crew: [captain, { rank: "cook" }] })).toBe("output.crew[1].rank is not one of the allowed values");
    expect(check(CREW, { ship: "Crow", crew: [{ rank: "mate", age: 1.5 }] })).toBe("output.crew[0].age must be integer, not number");
    expect(check(CREW, { ship: "Crow", crew: [{ rank: "mate", age: 12 }] })).toBe("output.crew[0].age is less than 16");
    expect(check(CREW, { ship: "Crow", crew: [{ rank: "mate", age: 90 }] })).toBe("output.crew[0].age must be less than 90");
    expect(check(CREW, { ship: "Crow", crew: [captain], flag: true })).toBe("output.flag is not allowed");
});

test("string length counts characters, not UTF-16 units", () => {
    expect(check({ type: "string", maxLength: 2 }, "🏴🏴")).toBeUndefined();
    expect(check({ type: "string", maxLength: 1 }, "🏴🏴")).toBeDefined();
});

test("anyOf, oneOf, allOf, const, type lists and additionalProperties schemas are checked", () => {
    const gold = { anyOf: [{ type: "integer" }, { type: "null" }] };
    expect(check(gold, null)).toBeUndefined();
    expect(check(gold, "3")).toBe("output matches none of the allowed schemas");
    const one = { oneOf: [{ type: "number" }, { type: "integer" }] };
    expect(check(one, 1.5)).toBeUndefined();
    expect(check(one, 1)).toBe("output matches 2 of the allowed schemas, not exactly one");
    expect(check({ allOf: [{ minimum: 1 }, { maximum: 2 }] }, 3)).toBe("output is more than 2");
    expect(check({ const: { a: [1, { b: 2 }] } }, { a: [1, { b: 2 }] })).toBeUndefined();
    expect(check({ const: { a: [1, { b: 2 }] } }, { a: [1, { b: 3 }] })).toBe("output is not the required value");
    expect(check({ type: ["string", "null"] }, 1)).toBe("output must be string or null, not number");
    expect(check({ additionalProperties: { type: "string" } }, { a: "x", b: 1 })).toBe("output.b must be string, not number");
});

test("property names that exist on Object.prototype are treated as data", () => {
    expect(check({ required: ["constructor"] }, {})).toBe("output.constructor is missing");
    expect(check({ properties: { a: {} }, additionalProperties: false }, { toString: 1 })).toBe("output.toString is not allowed");
    const ownProto = readOutput({ additionalProperties: false }, '{"__proto__":{"a":1}}');
    expect(ownProto).toEqual({ outputError: "output.__proto__ is not allowed" });
    expect(outputSchemaProblem({ $ref: "#/$defs/toString", $defs: {} })).toBeDefined();
});

test("a recursive schema checks a nested value", () => {
    const island: OutputSchema = { $ref: "#/$defs/island", $defs: {
        island: { type: "object", properties: { name: { type: "string" }, next: { $ref: "#/$defs/island" } }, required: ["name"] },
    } };
    expect(check(island, { name: "a", next: { name: "b", next: { name: "c" } } })).toBeUndefined();
    expect(check(island, { name: "a", next: { name: "b", next: {} } })).toBe("output.next.next.name is missing");
});

test("a schema the host cannot check is named before the prompt runs", () => {
    expect(outputSchemaProblem({ properties: { a: { pattern: "^x" } } })).toBe("#/properties/a/pattern is not a supported keyword");
    expect(outputSchemaProblem({ uniqueItems: true })).toBe("#/uniqueItems is not a supported keyword");
    expect(outputSchemaProblem({ type: "map" })).toBe("#/type must name JSON types");
    expect(outputSchemaProblem({ properties: [] })).toBe("#/properties must be an object");
    expect(outputSchemaProblem({ items: [{}] })).toBe("#/items must be an object or a boolean");
    expect(outputSchemaProblem({ required: "a" })).toBe("#/required must be a list of names");
    expect(outputSchemaProblem({ minItems: -1 })).toBe("#/minItems must be a whole number of 0 or more");
    expect(outputSchemaProblem({ anyOf: [] })).toBe("#/anyOf must be a list of schemas");
    expect(outputSchemaProblem({ $ref: "https://example.com/map.json" })).toContain("#/$ref must be");
    expect(outputSchemaProblem({ description: "x".repeat(MAX_OUTPUT_SCHEMA_BYTES) })).toContain("larger than");
    let deep: OutputSchema = {};
    for (let level = 0; level < 100; level += 1) deep = { items: deep };
    expect(outputSchemaProblem(deep)).toContain("nested more than");
    expect(outputSchemaProblem({ title: "Map", description: "d", default: 1, examples: [], format: "date" })).toBeUndefined();
});

test("the JSON is read from the whole text, a closing fence, or the first line that opens a value", () => {
    const value = { output: { gold: 3 } };
    expect(readOutput({}, ' {"gold":3}\n')).toEqual(value);
    expect(readOutput({}, '```json\n{"gold":3}\n```')).toEqual(value);
    expect(readOutput({}, 'Earlier:\n```\nnotes\n```\nThe count:\n```json\n{\n  "gold": 3\n}\n```')).toEqual(value);
    expect(readOutput({}, 'The count, matey:\n{\n  "gold": 3\n}')).toEqual(value);
    for (const text of ["Three coins.", 'Gold {"gold":3} aboard', '{"gold":3}\nThat is all.', '```json\n{"gold":\n```']) {
        expect(readOutput({}, text)).toEqual({ outputError: "the final text has no JSON value" });
    }
    expect(readOutput({}, undefined)).toEqual({ outputError: "the turn ended without text" });
});

test("a check that would run without end stops with an error", () => {
    const loop: OutputSchema = { $ref: "#" };
    expect(outputSchemaProblem(loop)).toBeUndefined();
    expect(readOutput(loop, "1")).toEqual({ outputError: "the output is nested too deeply to check against its schema" });

    const doubling: Record<string, unknown> = { end: { type: "string" } };
    for (let level = 0; level < 40; level += 1) {
        const next = { $ref: level === 0 ? "#/$defs/end" : `#/$defs/d${level - 1}` };
        doubling[`d${level}`] = { anyOf: [next, next] };
    }
    const started = performance.now();
    expect(readOutput({ $ref: "#/$defs/d39", $defs: doubling }, "1"))
        .toEqual({ outputError: "the output is too large to check against its schema" });
    expect(performance.now() - started).toBeLessThan(1_000);
});

test("an output or a schema nested too deeply to send is refused", () => {
    const nested = (levels: number) => "[".repeat(levels) + "]".repeat(levels);
    expect(readOutput({}, nested(256))).toHaveProperty("output");
    for (const levels of [257, 100_000]) {
        expect(readOutput({}, nested(levels))).toEqual({ outputError: "the output is nested more than 256 levels deep" });
        expect(outputSchemaProblem({ const: JSON.parse(nested(levels)) })).toContain("nested more than");
    }
});

test("a large output with many openings is refused in linear time", () => {
    const started = performance.now();
    expect(readOutput({}, "[\n".repeat(200_000))).toEqual({ outputError: "the final text has no JSON value" });
    expect(performance.now() - started).toBeLessThan(1_000);
});
