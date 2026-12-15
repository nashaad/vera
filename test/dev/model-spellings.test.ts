import { expect, test } from "bun:test";

import { modelSpellings, renderModelSpellings } from "../../dev/model-spellings.ts";

function models(count: number, id: string, name: string): Record<string, unknown> {
    return Object.fromEntries(Array.from({ length: count }, (_, index) => [`${id}-${index}`, { name: `${name} ${index}` }]));
}

test("@core a word takes the spelling most names agree on, and rare or split spellings are left out", () => {
    expect(modelSpellings({
        one: { models: { ...models(6, "minimax-m", "MiniMax M"), ...models(4, "rare", "RaRe") } },
        two: { models: { ...models(2, "x-minimax", "X Minimax"), ...models(5, "split", "SPlit") } },
        three: { models: models(5, "z-split", "Z SpliT") },
    })).toEqual({ minimax: "MiniMax" });
});

test("@core an ordinary capital is kept only for a word that starts model names", () => {
    expect(modelSpellings({ one: { models: models(5, "qwen-coder", "Qwen Coder") } })).toEqual({ qwen: "Qwen" });
});

test("@core a name that repeats the id in lowercase is ignored", () => {
    expect(modelSpellings({ one: { models: { ...models(9, "glm-a", "glm-a"), ...models(5, "glm-b", "GLM B") } } })).toEqual({ glm: "GLM" });
});

test("@core a provider named after its id is kept, and one with an unrelated name is not", () => {
    expect(modelSpellings({
        moonshotai: { name: "Moonshot AI", models: {} },
        acme: { name: "Other Company", models: {} },
        plain: { name: "plain", models: {} },
    })).toEqual({ moonshotai: "Moonshot AI" });
});

test("@core input that is not a provider document gives no spellings", () => {
    expect(modelSpellings(undefined)).toEqual({});
    expect(modelSpellings({ one: null, two: { models: [] } })).toEqual({});
});

test("@core the generated file quotes every spelling", () => {
    expect(renderModelSpellings({ a: 'A"b' })).toContain('    ["a", "A\\"b"],\n');
});

test("a digit-led token takes the spelling most names agree on, and a default spelling is not stored", () => {
    expect(modelSpellings({
        one: { models: { ...models(5, "gpt-4o", "GPT 4o"), ...models(5, "qwen-35b", "Qwen 35B") } },
    })).toEqual({ gpt: "GPT", "4o": "4o", qwen: "Qwen" });
});

test("a digit-led token written in its default capital form is not stored", () => {
    expect(modelSpellings({
        one: { models: models(6, "qwen-35b", "Qwen 35B") },
    })).toEqual({ qwen: "Qwen" });
});
