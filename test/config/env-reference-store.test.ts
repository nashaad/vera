import { expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { checkVeraConfigValue, loadVeraConfig, updateVeraConfigDefaults } from "../../src/config.ts";

const config = {
    schema_version: 1,
    model: "crow-model",
    providers: {
        gateway: { protocol: "openai-chat", credential: "none", base_url: "{env:GATEWAY_URL}" },
    },
    provider_endpoints: { cerebras: "{env:CEREBRAS_URL}" },
    model_feed_url: "{env:FEED_URL}",
    curated_models_url: "{env:CURATED_URL}",
    hooks: [{ phase: "pre_turn", argv: ["crow-hook", "{env:HOOK_TOKEN}"] }],
};

test("@core config URL and hook references remain raw after a real settings write", () => {
    const root = mkdtempSync(join(tmpdir(), "vera-env-config-"));
    try {
        const path = join(root, "config.json");
        writeFileSync(path, JSON.stringify(config));
        const loaded = loadVeraConfig({ path });
        expect(loaded.providers?.gateway?.base_url).toBe("{env:GATEWAY_URL}");
        expect(loaded.provider_endpoints?.cerebras).toBe("{env:CEREBRAS_URL}");
        expect(loaded.model_feed_url).toBe("{env:FEED_URL}");
        expect(loaded.curated_models_url).toBe("{env:CURATED_URL}");
        expect(loaded.hooks?.[0]?.argv[1]).toBe("{env:HOOK_TOKEN}");
        updateVeraConfigDefaults({ model: "other-model" }, { path });
        const written = JSON.parse(readFileSync(path, "utf8"));
        expect(written.providers.gateway.base_url).toBe("{env:GATEWAY_URL}");
        expect(written.provider_endpoints.cerebras).toBe("{env:CEREBRAS_URL}");
        expect(written.model_feed_url).toBe("{env:FEED_URL}");
        expect(written.curated_models_url).toBe("{env:CURATED_URL}");
        expect(written.hooks[0].argv).toEqual(["crow-hook", "{env:HOOK_TOKEN}"]);
    } finally {
        rmSync(root, { recursive: true, force: true });
    }
});

test("config URL fields require whole valid references or ordinary valid URLs", () => {
    const path = join(tmpdir(), "vera-env-config", "config.json");
    for (const invalid of ["{env:BAD-NAME}", "{env:}", " {env:FEED_URL} ", "{ENV:FEED_URL}"]) {
        for (const field of ["model_feed_url", "curated_models_url"]) {
            expect(() => checkVeraConfigValue(path, { ...config, [field]: invalid })).toThrow();
        }
        expect(() => checkVeraConfigValue(path, {
            ...config, provider_endpoints: { cerebras: invalid },
        })).toThrow();
        expect(() => checkVeraConfigValue(path, {
            ...config, providers: { gateway: { ...config.providers.gateway, base_url: invalid } },
        })).toThrow();
    }
    const literal = "https://example.invalid/path/{env:FEED_URL}";
    const parsed = checkVeraConfigValue(path, {
        ...config, model_feed_url: literal, curated_models_url: "",
    });
    expect(parsed.model_feed_url).toBe(literal);
    expect(parsed.curated_models_url).toBe("");
});
