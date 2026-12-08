import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, test } from "bun:test";

import {
    contextLimitFromValue,
    contextLimitNow,
    contextLimitOptions,
    contextLimitStatus,
    parseContextLimit,
} from "../../clients/ui/src/models/context-limit.ts";
import { ContextLimitControl } from "../../clients/ui/src/pages/settings/ContextSection.tsx";
import { CONTEXT_LIMIT_CHOICES } from "../../src/engine/context-limit-options.ts";
import { overrideStatus } from "../../src/engine/override-status.ts";

function settings(row: Record<string, unknown>): unknown {
    return { model: "m", overrides: { rows: [{ key: "compactionTriggerFraction", source: "default", value: 0.82 }, { key: "contextLimit", ...row }] } };
}

describe("context limit state", () => {
    test("@core a configured limit reads as set and live", () => {
        const state = parseContextLimit(settings({ source: "configured", value: 65_536 }));
        expect(state).toEqual({ tokens: 65_536, source: "set", reads: "live" });
        expect(contextLimitNow(state!)).toBe("64k");
        expect(contextLimitStatus(state!)).toBe("Set by you. Read live.");
    });

    test("@core the default reads as default and has no configured tokens, whatever window the row carries", () => {
        const state = parseContextLimit(settings({ source: "default", value: 1_000_000 }));
        expect(state).toEqual({ source: "default", reads: "live" });
        expect(contextLimitNow(state!)).toBe("Auto, each model's maximum");
        expect(contextLimitStatus(state!)).toBe("Shipped default. Read live.");
    });

    test("@core an inert row carries its reason", () => {
        const state = parseContextLimit(settings({ source: "configured", value: 8192, inert: "the model has no window" }));
        expect(state).toEqual({ tokens: 8192, source: "set", reads: "inert", inert: "the model has no window" });
        expect(contextLimitStatus(state!)).toBe("Set by you. Not read: the model has no window.");
    });

    test("@core the status words are the ones the TUI computes", () => {
        for (const fact of [
            { source: "configured", inert: undefined },
            { source: "default", inert: undefined },
            { source: "configured", inert: "why" },
            { source: "default", inert: "why" },
        ] as const) {
            const state = parseContextLimit(settings({ source: fact.source, ...(fact.inert === undefined ? {} : { inert: fact.inert }), value: 4096 }))!;
            const shared = overrideStatus(fact);
            expect([state.source, state.reads]).toEqual([shared.source, shared.reads]);
        }
    });

    test("@core settings without a context limit row, or malformed ones, give no state", () => {
        expect(parseContextLimit(undefined)).toBeUndefined();
        expect(parseContextLimit({ model: "m" })).toBeUndefined();
        expect(parseContextLimit({ overrides: { rows: [{ key: "compactionTriggerFraction", source: "default" }] } })).toBeUndefined();
        expect(parseContextLimit({ overrides: { rows: "x" } })).toBeUndefined();
        expect(parseContextLimit(settings({ source: "configured", value: "lots" }))).toEqual({ source: "set", reads: "live" });
    });
});

describe("context limit choices", () => {
    test("@core the options are the shared presets, Auto first", () => {
        const options = contextLimitOptions(undefined);
        expect(options.map((option) => option.label)).toEqual(CONTEXT_LIMIT_CHOICES.map((choice) => choice.label));
        expect(options[0]).toMatchObject({ value: "auto", label: "Auto" });
        expect(options.map((option) => option.label)).toEqual(["Auto", "8k", "16k", "32k", "64k", "128k", "200k", "256k", "512k"]);
    });

    test("@core a configured value outside the presets is listed so the select can show it", () => {
        const options = contextLimitOptions(100_000);
        expect(options.at(-1)).toMatchObject({ value: "100000", label: "98k" });
        expect(contextLimitOptions(65_536)).toHaveLength(CONTEXT_LIMIT_CHOICES.length);
    });

    test("@core a select value maps to tokens, Auto to null, anything else to nothing", () => {
        expect(contextLimitFromValue("auto")).toBeNull();
        expect(contextLimitFromValue("131072")).toBe(131_072);
        expect(contextLimitFromValue("0")).toBeUndefined();
        expect(contextLimitFromValue("-5")).toBeUndefined();
        expect(contextLimitFromValue("abc")).toBeUndefined();
        expect(contextLimitFromValue("1.5")).toBeUndefined();
    });
});

describe("context limit control", () => {
    const noop = (): void => undefined;

    test("@core shows the configured value selected and enables Default", () => {
        const html = renderToStaticMarkup(createElement(ContextLimitControl, { limit: { tokens: 65_536, source: "set", reads: "live" }, saving: false, onChange: noop }));
        expect(html).toMatch(/<option value="65536"[^>]*selected="">64k/);
        expect(html).toContain('data-action="context-limit-default"');
        expect(html).not.toMatch(/data-action="context-limit-default"[^>]*disabled/);
        expect(html).not.toMatch(/disabled[^>]*data-action="context-limit-default"/);
    });

    test("@core with no override, Auto is selected and Default is disabled", () => {
        const html = renderToStaticMarkup(createElement(ContextLimitControl, { limit: { source: "default", reads: "live" }, saving: false, onChange: noop }));
        expect(html).toMatch(/<option value="auto"[^>]*selected="">Auto/);
        expect(/<button[^>]*context-limit-default[^>]*disabled|<button[^>]*disabled[^>]*context-limit-default/.test(html)).toBe(true);
    });

    test("@core while saving, both controls are disabled", () => {
        const html = renderToStaticMarkup(createElement(ContextLimitControl, { limit: { tokens: 8192, source: "set", reads: "live" }, saving: true, onChange: noop }));
        expect(/<select[^>]*disabled/.test(html)).toBe(true);
        expect(/<button[^>]*disabled/.test(html)).toBe(true);
    });
});
