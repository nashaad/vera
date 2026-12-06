import { describe, expect, test } from "bun:test";

import type { ModelEntry, ModelSettings } from "../../clients/ui/src/models/settings.ts";
import {
    ANY_PROVIDER,
    BROWSER_TABS,
    cutoffLabel,
    entryKey,
    fromProvider,
    modelFacts,
    modelCountText,
    pickSelection,
    probeLine,
    providerOrder,
} from "../../clients/ui/src/models/browser/rows.ts";

function entry(overrides: Partial<ModelEntry> = {}): ModelEntry {
    return {
        provider: "vera-test",
        model: "fast-one",
        label: "Fast One",
        onPareto: false,
        verified: true,
        hidden: false,
        recommended: false,
        levels: [],
        available: true,
        ...overrides,
    };
}

function settings(overrides: Partial<ModelSettings> = {}): ModelSettings {
    return {
        provider: "vera-test",
        model: "fast-one",
        effort: "high",
        efforts: ["low", "high"],
        shortlist: [],
        catalog: [],
        ...overrides,
    };
}

function value(rows: ReturnType<typeof modelFacts>, label: string): string | undefined {
    return rows.find((row) => row.label === label)?.value;
}

describe("modelFacts", () => {
    test("omits scores, prices and front while keeping context", () => {
        const rows = modelFacts(entry({ pricing: { input: 3, output: 15 }, waScore: 1400, onPareto: true }), false);
        expect(rows.map((row) => row.label)).not.toContain("Blended price");
        expect(rows.map((row) => row.label)).not.toContain("Listed price");
        expect(rows.map((row) => row.label)).not.toContain("WA score");
        expect(rows.map((row) => row.label)).not.toContain("Front");
        expect(value(rows, "Context")).toBe("Not listed");
    });

    test("shows the probe reason when verification failed", () => {
        const rows = modelFacts(entry({ verified: false, verificationError: "model_not_found" }), false);
        expect(value(rows, "Verified")).toBe("model_not_found");
    });

    test("says No for an unverified model with no reason", () => {
        expect(value(modelFacts(entry({ verified: false }), false), "Verified")).toBe("No");
    });

    test("images read yes, no or unknown", () => {
        expect(value(modelFacts(entry({ imageSupport: true }), false), "Images")).toBe("Yes");
        expect(value(modelFacts(entry({ imageSupport: false }), false), "Images")).toBe("No");
        expect(value(modelFacts(entry(), false), "Images")).toBe("Unknown");
    });

    test("shortlist follows the pinned flag and the model id is provider/model", () => {
        const rows = modelFacts(entry(), true);
        expect(value(rows, "Favorite")).toBe("Yes");
        expect(value(rows, "Model ID")).toBe("vera-test/fast-one");
    });

    test("context is shown in thousands or millions", () => {
        expect(value(modelFacts(entry({ contextWindow: 200_000 }), false), "Context")).toBe("200K");
        expect(value(modelFacts(entry({ contextWindow: 1_000_000 }), false), "Context")).toBe("1M");
    });
});

describe("model counts", () => {
    test("names the total and the not-offered part only when it exists", () => {
        expect(modelCountText(404, 3)).toBe("404 models, 3 not offered now");
        expect(modelCountText(1, 1)).toBe("1 model, 1 not offered now");
        expect(modelCountText(9, 0)).toBe("9 models");
    });
});

describe("pickSelection", () => {
    const rows = [entry({ model: "a" }), entry({ model: "b" }), entry({ model: "c" })];

    test("keeps the chosen row while it is listed", () => {
        expect(pickSelection(rows, entryKey(rows[1]!), undefined)?.model).toBe("b");
    });

    test("falls back to the current model, then the first row", () => {
        expect(pickSelection(rows, "vera-test/gone", { model: "c" })?.model).toBe("c");
        expect(pickSelection(rows, undefined, undefined)?.model).toBe("a");
    });

    test("is undefined when nothing is listed", () => {
        expect(pickSelection([], undefined, undefined)).toBeUndefined();
    });
});

describe("provider filter", () => {
    const pinned = entry({ provider: "codex", model: "a" });
    const catalog = [
        pinned,
        entry({ provider: "openrouter", model: "b" }),
        entry({ provider: "openrouter", model: "c" }),
        entry({ provider: "anthropic", model: "d" }),
    ];

    test("lists connections with the most models first", () => {
        expect(providerOrder(settings({ shortlist: [pinned], catalog }))).toEqual(["openrouter", "codex", "anthropic"]);
    });

    test("keeps one connection's rows, or every row for Any", () => {
        expect(fromProvider(catalog, "openrouter").map((row) => row.model)).toEqual(["b", "c"]);
        expect(fromProvider(catalog, ANY_PROVIDER)).toBe(catalog);
        expect(fromProvider([pinned], "openrouter")).toEqual([]);
    });
});

describe("browser tabs", () => {
    test("lists every model first", () => {
        expect(BROWSER_TABS).toEqual(["All models", "Favorites", "Defaults", "Help"]);
    });
});

describe("browser labels", () => {
    test("cutoffs read Any or a plus floor", () => {
        expect(cutoffLabel("any")).toBe("Any");
        expect(cutoffLabel("1400")).toBe("1400+");
    });

    test("probe results name the pass or the reason", () => {
        expect(probeLine({ ok: true })).toBe("Probe passed.");
        expect(probeLine({ ok: false, reason: "timeout" })).toBe("Probe failed: timeout");
    });
});
