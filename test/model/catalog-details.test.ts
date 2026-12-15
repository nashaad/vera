import { expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { effectiveCatalog } from "../../src/model/catalog.ts";
import { writeProviderCatalogSnapshot } from "../../src/model/catalog-cache.ts";
import { MODEL_PRICES_SCHEMA_VERSION } from "../../src/model/price-list.ts";
import { mergeModelDetails, storedReasoningLevels } from "../../src/model/catalog-details.ts";
import { startingEffort } from "../../src/model/effort-ladder.ts";
import { modelNameFromId } from "../../src/model/model-names.ts";

function state(name: string, context: number, fetchedAt: string): unknown {
    return {
        schema_version: MODEL_PRICES_SCHEMA_VERSION,
        fetched_at: fetchedAt,
        details_version: 1,
        providers: {
            deepseek: {
                "deepseek-flash": {
                    name,
                    reasoning_options: [
                        { type: "effort", values: ["max", "none", "low", "high"] },
                        { type: "toggle" },
                    ],
                    limits: { context },
                },
            },
        },
    };
}

test("stored effort values map none to Off and keep ladder order", () => {
    expect(storedReasoningLevels("openrouter", [
        { type: "toggle" },
        { type: "effort", values: ["max", "none", "low", "high", "warp"] },
    ])).toEqual([
        { id: "off", label: "Off", wire: "none" },
        { id: "low", label: "Low" },
        { id: "high", label: "High" },
        { id: "max", label: "Max" },
        { id: "warp", label: "Warp" },
    ]);
});

test("a toggle adds Off where the request format can switch thinking off", () => {
    const options = [
        { type: "toggle" as const },
        { type: "effort" as const, values: ["low", "high"] },
    ];
    expect(storedReasoningLevels("deepseek", options)).toEqual([
        { id: "off", label: "Off" },
        { id: "low", label: "Low" },
        { id: "high", label: "High" },
    ]);
    expect(storedReasoningLevels("openrouter", options).map((level) => level.id))
        .toEqual(["low", "high"]);
});

test("a saved effort missing from stored levels uses the nearest offered level", () => {
    const levels = storedReasoningLevels("openrouter", [
        { type: "effort", values: ["none", "high", "xhigh"] },
    ]).map((level) => level.id);
    expect(startingEffort("max", levels)).toBe("xhigh");
    expect(startingEffort("max", ["high", "xhigh"])).toBe("xhigh");
});

test("a toggle without effort values offers no invented effort choice", () => {
    const merged = mergeModelDetails("deepseek", {
        id: "deepseek-flash",
        label: modelNameFromId("deepseek-flash"),
        levels: [],
    }, {
        name: "DeepSeek V4.1 Flash 1214",
        reasoning_options: [{ type: "toggle" }],
    });
    expect(merged.levels).toEqual([]);
    expect(merged.levels_known).toBe(true);
});

test("provider listing labels, effort levels and context outrank stored data", () => {
    const details = {
        name: "Stored Name",
        reasoning_options: [{ type: "effort" as const, values: ["low", "high"] }],
        limits: { context: 64_000 },
    };
    const named = mergeModelDetails("deepseek", {
        id: "model",
        label: "Provider Label",
        levels: [{ id: "medium", label: "Medium" }],
        context_window: 32_000,
    }, details);
    expect(named.label).toBe("Provider Label");
    expect(named.levels.map((level) => level.id)).toEqual(["medium"]);
    expect(named.context_window).toBe(32_000);

    const explicitEmpty = mergeModelDetails("deepseek", {
        id: "model",
        label: "Provider Label",
        levels: [],
        levels_known: true,
    }, details);
    expect(explicitEmpty.levels).toEqual([]);
    expect(explicitEmpty.levels_known).toBe(true);
});

test("stored data fills a default label, empty levels and missing context", () => {
    const merged = mergeModelDetails("deepseek", {
        id: "deepseek-flash",
        label: modelNameFromId("deepseek-flash"),
        levels: [],
    }, {
        name: "DeepSeek V4.1 Flash 1214",
        reasoning_options: [{ type: "effort", values: ["none", "low", "high", "max"] }],
        limits: { context: 777_000 },
    });
    expect(merged.label).toBe("DeepSeek V4.1 Flash 1214");
    expect(merged.levels.map((level) => level.id)).toEqual(["off", "low", "high", "max"]);
    expect(merged.levels.find((level) => level.id === "off")?.wire).toBe("none");
    expect(merged.levels_known).toBe(true);
    expect(merged.context_window).toBe(777_000);
});

test("changing stored data behind one id changes the next catalog read", () => {
    const root = mkdtempSync(join(tmpdir(), "vera-model-details-"));
    try {
        const cacheDir = join(root, "cache");
        const modelPricesPath = join(root, "model-prices.json");
        const shippedPath = join(root, "absent-shipped.json");
        writeProviderCatalogSnapshot({
            schema_version: 2,
            provider: "deepseek",
            models: [{
                id: "deepseek-flash",
                label: modelNameFromId("deepseek-flash"),
                levels: [],
            }],
        }, { cacheDir });
        writeFileSync(modelPricesPath, JSON.stringify(
            state("DeepSeek V4.1 Flash 1214", 777_000, "2099-01-01T00:00:00.000Z"),
        ));
        const options = { cacheDir, modelPricesPath, shippedModelDetailsPath: shippedPath };

        const first = effectiveCatalog("deepseek", options).models
            .find((model) => model.id === "deepseek-flash");
        expect(first?.id).toBe("deepseek-flash");
        expect(first?.label).toBe("DeepSeek V4.1 Flash 1214");
        expect(first?.context_window).toBe(777_000);

        writeFileSync(modelPricesPath, JSON.stringify(
            state("DeepSeek V4.1 Flash 1315 Preview", 888_000, "2099-01-02T00:00:00.000Z"),
        ));
        const second = effectiveCatalog("deepseek", options).models
            .find((model) => model.id === "deepseek-flash");
        expect(second?.id).toBe("deepseek-flash");
        expect(second?.label).toBe("DeepSeek V4.1 Flash 1315 Preview");
        expect(second?.context_window).toBe(888_000);
    } finally {
        rmSync(root, { recursive: true, force: true });
    }
});
