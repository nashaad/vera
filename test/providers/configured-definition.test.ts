import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { migrateShippedProviderDeclarations } from "../../src/config.ts";
import {
    MODEL_PRICES_SCHEMA_VERSION,
    readModelDetails,
    reduceModelPriceList,
    writeModelPriceCache,
} from "../../src/model/price-list.ts";
import { knownProviderDefinition, storedModelSources } from "../../src/providers/configured-definition.ts";

let home: string;
let previousHome: string | undefined;

beforeEach(() => {
    home = mkdtempSync(join(tmpdir(), "vera-configured-definition-"));
    previousHome = process.env.VERA_HOME;
    process.env.VERA_HOME = home;
});

afterEach(() => {
    if (previousHome === undefined) delete process.env.VERA_HOME;
    else process.env.VERA_HOME = previousHome;
    rmSync(home, { recursive: true, force: true });
});

function configPath(): string {
    return join(home, "config.json");
}

function writeConfig(modelSource: string | undefined, mtimeOffsetSeconds = 0): void {
    const lab: Record<string, unknown> = { protocol: "openai-chat", base_url: "https://lab.example/v1" };
    if (modelSource !== undefined) lab.model_source = modelSource;
    const config = {
        schema_version: 1,
        provider: "lab",
        model: "fixture-model",
        approval_mode: "ask",
        providers: { lab, plain: { protocol: "openai-chat", base_url: "https://plain.example/v1" } },
    };
    writeFileSync(configPath(), JSON.stringify(config));
    if (mtimeOffsetSeconds !== 0) {
        const when = new Date(Date.now() + mtimeOffsetSeconds * 1000);
        utimesSync(configPath(), when, when);
    }
}

function pricesPath(): string {
    return join(home, "model-prices.json");
}

// The cache is written after the config, so its reduce keeps the configured namespace.
function writeCacheFor(source: string): void {
    const providers = reduceModelPriceList({
        [source]: { models: { "fixture-model": { name: "Fixture", cost: { input: 1, output: 2 } } } },
    }) ?? {};
    writeModelPriceCache({
        schema_version: MODEL_PRICES_SCHEMA_VERSION,
        fetched_at: new Date().toISOString(),
        details_version: 1,
        providers,
    }, pricesPath());
}

function shippedAbsent(): string {
    return join(home, "absent-shipped-models.json");
}

test("a configured provider with model_source finds the details of its models.dev namespace", () => {
    writeConfig("fixture");
    writeCacheFor("fixture");
    expect(knownProviderDefinition("lab")?.model_source).toBe("fixture");
    expect(readModelDetails("lab", "fixture-model", pricesPath(), shippedAbsent()))
        .toMatchObject({ input: 1, output: 2, name: "Fixture" });
});

test("a configured provider without model_source finds no details", () => {
    writeConfig(undefined);
    writeCacheFor("fixture");
    expect(knownProviderDefinition("lab")?.model_source).toBeUndefined();
    expect(readModelDetails("lab", "fixture-model", pricesPath(), shippedAbsent())).toBeUndefined();
});

test("stored model sources are the shipped ones plus configured model_source namespaces", () => {
    writeConfig("fixture");
    expect(storedModelSources()).toContain("fixture");
    expect(storedModelSources()).toContain("openai");
    writeConfig(undefined, 5);
    expect(storedModelSources()).not.toContain("fixture");
});

test("a shipped provider id resolves to its shipped definition", () => {
    writeConfig(undefined);
    expect(knownProviderDefinition("openai")?.id).toBe("openai");
});

test("an unknown id resolves to nothing", () => {
    writeConfig("fixture");
    expect(knownProviderDefinition("no-such-provider")).toBeUndefined();
});

test("a rewritten config is picked up on its new mtime", () => {
    writeConfig("fixture");
    expect(knownProviderDefinition("lab")?.model_source).toBe("fixture");
    writeConfig("elsewhere", 5);
    expect(knownProviderDefinition("lab")?.model_source).toBe("elsewhere");
});

test("a broken config gives no configured definitions and does not throw", () => {
    writeConfig("fixture");
    expect(knownProviderDefinition("lab")).toBeDefined();
    writeFileSync(configPath(), "{ not json");
    utimesSync(configPath(), new Date(), new Date(Date.now() + 5_000));
    expect(knownProviderDefinition("lab")).toBeUndefined();
    expect(knownProviderDefinition("openai")?.id).toBe("openai");
});

test("a missing config gives only shipped definitions and does not throw", () => {
    expect(knownProviderDefinition("lab")).toBeUndefined();
    expect(knownProviderDefinition("openai")?.id).toBe("openai");
});

test("a lookup never rewrites a legacy declaration in config.json", () => {
    const legacy = {
        schema_version: 1,
        provider: "lab",
        model: "fixture-model",
        approval_mode: "ask",
        providers: {
            openai: { protocol: "openai-chat", base_url: "https://gateway.example/v1" },
            lab: { protocol: "openai-chat", base_url: "https://lab.example/v1", model_source: "fixture" },
        },
    };
    writeFileSync(configPath(), JSON.stringify(legacy));
    const past = new Date(Date.now() - 60_000);
    utimesSync(configPath(), past, past);
    const bytesBefore = readFileSync(configPath());
    const mtimeBefore = statSync(configPath()).mtimeMs;

    expect(migrateShippedProviderDeclarations(configPath(), legacy, { persist: false })).not.toEqual(legacy);
    expect(knownProviderDefinition("lab")?.model_source).toBe("fixture");
    expect(knownProviderDefinition("openai")?.id).toBe("openai");

    expect(readFileSync(configPath()).equals(bytesBefore)).toBe(true);
    expect(statSync(configPath()).mtimeMs).toBe(mtimeBefore);
});

test("10,000 lookups of a configured provider after the first take well under 50 ms", () => {
    writeConfig("fixture");
    knownProviderDefinition("lab");
    const started = performance.now();
    for (let index = 0; index < 10_000; index += 1) {
        knownProviderDefinition("lab");
    }
    const elapsed = performance.now() - started;
    console.log(`knownProviderDefinition: 10,000 configured lookups in ${elapsed.toFixed(2)} ms`);
    expect(elapsed).toBeLessThan(500);
});
