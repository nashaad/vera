import { expect, test } from "bun:test";

import { createGenericProviderAdapter } from "../../src/providers/generic.ts";
import type { ProviderDescriptor } from "../../src/providers/registry.ts";

function descriptor(
    overrides: Partial<ProviderDescriptor> = {},
): ProviderDescriptor {
    return {
        id: "openai",
        label: "OpenAI",
        shortLabel: "openai",
        code: "opn",
        access: "api_key",
        credential: "api_key",
        protocol: "openai-responses",
        baseUrl: "https://api.openai.com/v1",
        ...overrides,
    };
}

test("a missing API key fails before any request", () => {
    expect(() => createGenericProviderAdapter({
        provider: descriptor(),
        env: {},
    })).toThrow("No credentials for provider openai");
});

test("an empty API key in the environment counts as missing", () => {
    expect(() => createGenericProviderAdapter({
        provider: descriptor({ envVar: "OPENAI_API_KEY" }),
        env: { OPENAI_API_KEY: "" },
    })).toThrow("No credentials for provider openai");
});

test("an optional-key provider still needs a key for Responses", () => {
    expect(() => createGenericProviderAdapter({
        provider: descriptor({ credential: "api_key_optional" }),
        env: {},
    })).toThrow("Provider openai needs an API key");
});

test("a contributed provider keeps the protocol error before the key lookup", () => {
    expect(() => createGenericProviderAdapter({
        provider: descriptor({
            protocol: "contributed",
            behaviorId: "ollama",
            credential: "api_key",
        }),
        env: {},
    })).toThrow("Provider openai needs contributed behavior ollama");
});
