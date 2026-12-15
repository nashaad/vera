import { expect, test } from "bun:test";
import { checkVeraConfigValue } from "../../src/config.ts";
import { resolveProviders } from "../../src/providers/definitions.ts";

function providerConfig(fields: Record<string, unknown>) {
    return {
        schema_version: 1,
        provider: "gateway",
        model: "gateway-model",
        approval_mode: "ask",
        providers: { gateway: { protocol: "openai-chat", base_url: "https://gateway.example/v1", ...fields } },
    };
}

test("a declared provider carries its label and models.dev source into its definition", () => {
    const config = checkVeraConfigValue("config.json", providerConfig({ label: "Moonshot AI", model_source: "moonshotai", api_key_env: "MOONSHOT_API_KEY" }));
    expect(config.providers?.gateway?.label).toBe("Moonshot AI");
    expect(config.providers?.gateway?.model_source).toBe("moonshotai");
    const resolved = resolveProviders({ providers: config.providers }).find((provider) => provider.id === "gateway");
    expect(resolved?.definition.label).toBe("Moonshot AI");
    expect(resolved?.definition.short_label).toBe("Moonshot AI");
    expect(resolved?.definition.model_source).toBe("moonshotai");
});

test("a declared provider without a label is shown by its id", () => {
    const config = checkVeraConfigValue("config.json", providerConfig({}));
    const resolved = resolveProviders({ providers: config.providers }).find((provider) => provider.id === "gateway");
    expect(resolved?.definition.label).toBe("gateway");
    expect(resolved?.definition.model_source).toBeUndefined();
});

test("a model source that is not a provider id is rejected", () => {
    expect(() => checkVeraConfigValue("config.json", providerConfig({ model_source: "Not A Source" }))).toThrow(/model_source/);
});

test("a label that is blank or too long is rejected", () => {
    expect(() => checkVeraConfigValue("config.json", providerConfig({ label: "   " }))).toThrow(/label/);
    expect(() => checkVeraConfigValue("config.json", providerConfig({ label: "x".repeat(81) }))).toThrow(/label/);
});
