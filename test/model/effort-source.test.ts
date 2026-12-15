import { expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
    availableReasoningEfforts,
    reasoningEffortForModel,
    startingReasoningEffort,
} from "../../src/engine/model-settings.ts";
import { writeProviderCatalogSnapshot } from "../../src/model/catalog-cache.ts";
import type { CatalogModel, ProviderCatalog } from "../../src/model/catalog-shape.ts";
import { mergedEffortLevels } from "../../src/model/effort-levels.ts";
import { normalizeOpenRouterModels } from "../../src/model/openrouter-catalog.ts";
import { MODEL_PRICES_SCHEMA_VERSION } from "../../src/model/price-list.ts";
import { resolveReasoningSelection } from "../../src/model/reasoning-effort.ts";

// The listing accepts an effort and names none, so stored details decide.
const UNNAMED = "vendor/reasoner";
// The listing takes no effort, which stored details may not override.
const SILENT = "vendor/chat";
// The listing names its own levels, which win over stored details.
const ANNOUNCED = "vendor/announced";

interface Fixture {
    readonly cacheDir: string;
    readonly options: {
        readonly cacheDir: string;
        readonly modelPricesPath: string;
        readonly shippedModelDetailsPath: string;
    };
    cleanup(): void;
}

function makeFixture(input: {
    readonly openrouterModels?: readonly unknown[];
    readonly openaiModels?: readonly CatalogModel[];
    readonly stored?: Record<string, unknown>;
}): Fixture {
    const cacheDir = mkdtempSync(join(tmpdir(), "vera-effort-source-"));
    if (input.openrouterModels !== undefined) {
        writeProviderCatalogSnapshot(
            normalizeOpenRouterModels({ data: input.openrouterModels }),
            { cacheDir },
        );
    }
    if (input.openaiModels !== undefined) {
        const openai: ProviderCatalog = {
            schema_version: 2,
            provider: "openai",
            fetched_at: new Date().toISOString(),
            models: input.openaiModels,
        };
        writeProviderCatalogSnapshot(openai, { cacheDir });
    }
    const detailsDir = mkdtempSync(join(tmpdir(), "vera-effort-details-"));
    writeFileSync(join(detailsDir, "models.json"), JSON.stringify({
        schema_version: MODEL_PRICES_SCHEMA_VERSION,
        fetched_at: "2026-12-01T00:00:00.000Z",
        details_version: 1,
        providers: input.stored ?? {},
    }));
    // Absent on purpose: only the stored file above supplies model details.
    const shippedModelDetailsPath = join(detailsDir, "shipped.json");
    return {
        cacheDir,
        options: {
            cacheDir,
            modelPricesPath: join(detailsDir, "models.json"),
            shippedModelDetailsPath,
        },
        cleanup: () => {
            rmSync(cacheDir, { recursive: true, force: true });
            rmSync(detailsDir, { recursive: true, force: true });
        },
    };
}

function openrouterModel(
    id: string,
    extra: Record<string, unknown> = {},
): Record<string, unknown> {
    return {
        id,
        name: id.split("/").at(-1),
        supported_parameters: ["tools", "reasoning_effort"],
        ...extra,
    };
}

function storedLevels(levels: readonly string[]): Record<string, unknown> {
    return {
        openrouter: {
            [UNNAMED]: { name: "Reasoner", reasoning_options: [
                { type: "effort", values: levels },
            ] },
        },
    };
}

test("a listing that names no levels offers exactly the stored ones, and the request carries the picked one", async () => {
    const fixture = makeFixture({
        openrouterModels: [
            openrouterModel(UNNAMED, { reasoning: { mandatory: false } }),
        ],
        stored: storedLevels(["low", "high", "max"]),
    });
    try {
        const offered = availableReasoningEfforts(
            "openrouter",
            UNNAMED,
            fixture.options,
        );
        expect(offered).toEqual(["low", "high", "max"]);

        for (const picked of offered) {
            expect(await resolveReasoningSelection(
                "openrouter",
                UNNAMED,
                picked,
                fixture.options,
            )).toMatchObject({
                requested: picked,
                providerEffort: picked,
            });
        }
    } finally {
        fixture.cleanup();
    }
});

test("a model neither source knows offers no effort, sends none, and never fetches a listing", async () => {
    const fixture = makeFixture({
        openrouterModels: [
            openrouterModel(UNNAMED, { reasoning: { mandatory: false } }),
        ],
        stored: {},
    });
    const original = globalThis.fetch;
    globalThis.fetch = (() => {
        throw new Error("resolving an effort must not fetch a listing");
    }) as unknown as typeof globalThis.fetch;
    try {
        expect(availableReasoningEfforts(
            "openrouter",
            UNNAMED,
            fixture.options,
        )).toEqual([]);
        expect(await resolveReasoningSelection(
            "openrouter",
            UNNAMED,
            "high",
            fixture.options,
        )).toEqual({ requested: "high", inferred: false });
    } finally {
        globalThis.fetch = original;
        fixture.cleanup();
    }
});

test("a listing that takes no effort is not overridden by stored details", async () => {
    const fixture = makeFixture({
        openrouterModels: [openrouterModel(SILENT, {
            supported_parameters: ["tools"],
        })],
        stored: {
            openrouter: {
                [SILENT]: { name: "Chat", reasoning_options: [
                    { type: "effort", values: ["low", "high"] },
                ] },
            },
        },
    });
    try {
        expect(availableReasoningEfforts(
            "openrouter",
            SILENT,
            fixture.options,
        )).toEqual([]);
        expect(await resolveReasoningSelection(
            "openrouter",
            SILENT,
            "high",
            fixture.options,
        )).toEqual({ requested: "high", inferred: false });
    } finally {
        fixture.cleanup();
    }
});

test("picker and request agree for openai and openrouter", async () => {
    const fixture = makeFixture({
        openrouterModels: [
            openrouterModel(ANNOUNCED, {
                reasoning: { supported_efforts: ["low", "high"] },
            }),
            openrouterModel(SILENT, { supported_parameters: ["tools"] }),
        ],
        openaiModels: [
            {
                id: "gpt-test",
                label: "GPT Test",
                levels: [
                    { id: "high", label: "High" },
                    { id: "low", label: "Low" },
                ],
            },
            { id: "gpt-silent", label: "GPT Silent", levels: [] },
        ],
        stored: {
            openrouter: {
                [SILENT]: { name: "Chat", reasoning_options: [
                    { type: "effort", values: ["low", "high"] },
                ] },
            },
        },
    });
    try {
        const cases = [
            ["openrouter", ANNOUNCED],
            ["openrouter", SILENT],
            ["openai", "gpt-test"],
            ["openai", "gpt-silent"],
        ] as const;
        for (const [provider, model] of cases) {
            const offered = availableReasoningEfforts(provider, model, fixture.options);
            expect(await resolveReasoningSelection(
                provider,
                model,
                "high",
                fixture.options,
            )).toEqual(
                offered.length === 0
                    ? { requested: "high", inferred: false }
                    : {
                        requested: "high",
                        providerEffort: "high",
                        inferred: true,
                    },
            );
        }
    } finally {
        fixture.cleanup();
    }
});

test("openrouter and ollama with an unknown model offer no levels, send none, and keep the saved choice", async () => {
    const fixture = makeFixture({
        openrouterModels: [
            openrouterModel(UNNAMED, { reasoning: { mandatory: false } }),
        ],
        stored: {},
    });
    const LOCAL = "local:unknown";
    writeProviderCatalogSnapshot({
        schema_version: 2,
        provider: "ollama",
        fetched_at: new Date().toISOString(),
        models: [{ id: LOCAL, label: LOCAL, levels_known: false, levels: [] }],
    }, { cacheDir: fixture.cacheDir });
    try {
        for (const [provider, model] of [
            ["openrouter", UNNAMED],
            ["openrouter", "vendor/never-listed"],
            ["ollama", LOCAL],
        ] as const) {
            expect(mergedEffortLevels(provider, model, fixture.options))
                .toBeUndefined();
            expect(availableReasoningEfforts(provider, model, fixture.options))
                .toEqual([]);
            expect(startingReasoningEffort(provider, model, "high", [], fixture.options))
                .toBe("high");
            expect(reasoningEffortForModel(provider, model, "high", fixture.options))
                .toBeUndefined();
            expect(await resolveReasoningSelection(provider, model, "high", fixture.options))
                .toEqual({ requested: "high", inferred: false });
        }
    } finally {
        fixture.cleanup();
    }
});

test("levels the listing names are the ones offered, and stored levels never override them", async () => {
    const fixture = makeFixture({
        openrouterModels: [
            openrouterModel(ANNOUNCED, {
                reasoning: { supported_efforts: ["low", "high"] },
            }),
        ],
        stored: {
            openrouter: {
                [ANNOUNCED]: { name: "Announced", reasoning_options: [
                    { type: "effort", values: ["max"] },
                ] },
            },
        },
    });
    try {
        expect(mergedEffortLevels("openrouter", ANNOUNCED, fixture.options)
            ?.supportedEfforts).toEqual(["high", "low"]);
        expect(availableReasoningEfforts("openrouter", ANNOUNCED, fixture.options))
            .toEqual(["high", "low"]);
    } finally {
        fixture.cleanup();
    }
});
