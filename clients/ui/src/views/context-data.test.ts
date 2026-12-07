import { describe, expect, test } from "bun:test";
import { contextBreakdown, contextRows } from "./context-data.ts";
import type { ContextState } from "../session/model.ts";

function context(overrides: Partial<ContextState> = {}): ContextState {
    return { tokens: 100, capacity: 1000, estimated: false, components: [], ...overrides };
}

describe("context watch fallback", () => {
    test("marks an empty breakdown partial and separates reserve from free", () => {
        const result = contextBreakdown(context({ triggerTokens: 800 }));
        expect(result.partial).toBe(true);
        expect(result.remainder).toBe(100);
        expect(result.reserve).toBe(200);
        expect(result.free).toBe(700);
    });
    test("groups estimated items and keeps overestimates out of the remainder", () => {
        const result = contextBreakdown(context({ components: [
            { kind: "message", id: "a", source: "", displayName: "user", estimatedTokens: 120 },
            { kind: "tool_schema", id: "b", owner: "engine", source: "", displayName: "read", estimatedTokens: 10 },
        ] }));
        expect(result.categories.map((category) => category.label)).toEqual(["System tools", "Messages"]);
        expect(result.remainder).toBe(0);
        expect(result.reserve).toBeUndefined();
        expect(result.free).toBe(900);
    });
    test("uses whole-context host totals and the lower compaction threshold", () => {
        const result = contextBreakdown(context({ triggerTokens: 900, triggerFraction: 0.8 }), [
            { label: "Instructions", tokens: 150, count: 2 },
            { label: "Messages", tokens: 350, count: 650 },
        ]);
        expect(result.partial).toBe(false);
        expect(result.categories.map((category) => [category.label, category.tokens])).toEqual([["Instructions", 150], ["Messages", 350]]);
        expect(result.trigger).toBe(800);
    });
    test("shows empty, near-threshold, and over-window occupancy", () => {
        const empty = contextBreakdown(context({ tokens: 0, components: [], triggerFraction: 0.82 }));
        expect([empty.free, empty.reserve]).toEqual([820, 180]);
        const near = contextBreakdown(context({ tokens: 819, triggerFraction: 0.82 }));
        expect([near.free, near.reserve]).toEqual([1, 180]);
        const over = contextBreakdown(context({ tokens: 1200, triggerFraction: 0.82 }));
        expect([over.free, over.reserve]).toEqual([0, 0]);
    });
    test("uses stable tones and the same unaccounted and occupancy rows", () => {
        const rows = contextRows(contextBreakdown(context({ tokens: 500, triggerTokens: 800 }), [
            { label: "Instructions", tokens: 100, count: 1 },
            { label: "Skills", tokens: 20, count: 1 },
            { label: "System tools", tokens: 70, count: 1 },
            { label: "Messages", tokens: 60, count: 1 },
            { label: "System prompt", tokens: 50, count: 1 },
            { label: "Extension tools", tokens: 40, count: 1 },
            { label: "Custom agents", tokens: 30, count: 1 },
        ]));
        expect(rows.map(({ label, tokens, tone }) => [label, tokens, tone])).toEqual([
            ["Instructions", 100, "instructions"], ["Skills", 20, "skills"],
            ["System tools", 70, "system-tools"],
            ["Messages", 60, "messages"], ["System prompt", 50, "system-prompt"],
            ["Extension tools", 40, "extension-tools"], ["Custom agents", 30, "custom-agents"],
            ["Other", 130, "other"], ["Free space", 300, "free"], ["Compaction reserve", 200, "reserve"],
        ]);
        expect(new Set(rows.slice(0, 7).map((row) => row.tone)).size).toBe(7);
    });
    test("omits reserve and leaves the whole unused window free without a trigger", () => {
        const rows = contextRows(contextBreakdown(context({ tokens: 200 })));
        expect(rows.map(({ label, tokens }) => [label, tokens])).toEqual([["Other", 200], ["Free space", 800]]);
    });
    test("bounds reserve to unused space after the threshold", () => {
        const result = contextBreakdown(context({ tokens: 950, triggerFraction: 0.8 }));
        expect(result.reserve).toBe(50);
        expect(result.free).toBe(0);
        expect(result.trigger).toBe(800);
    });
});
