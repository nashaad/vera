import { expect, test } from "bun:test";

import { chmodSync, mkdtempSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
    loadVeraConfig,
    searchSkipFoldersInvalid,
    VeraConfigError,
} from "../../src/config.ts";
import { loadOptionalEffectiveVeraConfig } from "../../src/config/effective.ts";
import { defaultSearchSkipFolders, effectiveSearchSkipFolders } from "../../src/search-config.ts";

function fixture(raw: Record<string, unknown>): { directory: string; path: string } {
    const directory = mkdtempSync(join(tmpdir(), "vera-digitalocean-migration-"));
    const path = join(directory, "config.json");
    writeFileSync(path, `${JSON.stringify(raw, null, 2)}\n`, { mode: 0o600 });
    chmodSync(path, 0o600);
    return { directory, path };
}

function baseConfig(provider: Record<string, unknown>, extra: Record<string, unknown> = {}) {
    return {
        schema_version: 1,
        provider: "digitalocean",
        model: "account-model",
        approval_mode: "ask",
        providers: { digitalocean: provider },
        ...extra,
    };
}

function openaiConfig(provider: Record<string, unknown>, extra: Record<string, unknown> = {}) {
    return {
        schema_version: 1,
        provider: "openai",
        model: "gpt-5.4-nano",
        approval_mode: "ask",
        providers: { openai: provider },
        ...extra,
    };
}

test("@core recovery keeps a migratable config unchanged until an explicit repair", () => {
    const { directory, path } = fixture(baseConfig({
        protocol: "openai-chat",
        base_url: "https://inference.do-ai.run/v1",
        credential: "api_key",
    }, { context_limit: -1 }));
    const before = readFileSync(path, "utf8");
    try {
        expect(loadOptionalEffectiveVeraConfig({ path })?.provider).toBe("digitalocean");
        expect(readFileSync(path, "utf8")).toBe(before);
        expect(() => loadVeraConfig({ path })).toThrow(VeraConfigError);
        expect(readFileSync(path, "utf8")).toBe(before);
    } finally {
        rmSync(directory, { recursive: true, force: true });
    }
});

test("@core invalid search exclusions prevent implicit provider migration", () => {
    const { directory, path } = fixture(baseConfig({
        protocol: "openai-chat",
        base_url: "https://inference.do-ai.run/v1",
        credential: "api_key",
    }, { search: { skip_folders: ["~/kept", "relative-secret"] } }));
    const before = readFileSync(path, "utf8");
    try {
        const effective = loadOptionalEffectiveVeraConfig({ path });
        expect(effective?.search?.skip_folders).toContain("~/kept");
        expect(readFileSync(path, "utf8")).toBe(before);
        const strict = loadVeraConfig({ path });
        expect(searchSkipFoldersInvalid(strict)).toBe(true);
        expect(strict.search).toBeUndefined();
        expect(effectiveSearchSkipFolders(strict.search?.skip_folders)).toEqual(defaultSearchSkipFolders());
        expect(readFileSync(path, "utf8")).toBe(before);
    } finally {
        rmSync(directory, { recursive: true, force: true });
    }
});

test("an equivalent DigitalOcean custom declaration is removed atomically", () => {
    const { directory, path } = fixture(baseConfig({
        protocol: "openai-chat",
        base_url: "https://inference.do-ai.run/v1",
        credential: "api_key",
    }, { model_catalog_max_age_days: 3 }));
    try {
        const config = loadVeraConfig({ path });
        const disk = JSON.parse(readFileSync(path, "utf8")) as Record<string, unknown>;
        expect(config.provider).toBe("digitalocean");
        expect(config.model).toBe("account-model");
        expect(disk.providers).toBeUndefined();
        expect(disk.model_catalog_max_age_days).toBe(3);
        expect(statSync(path).mode & 0o777).toBe(0o600);
    } finally {
        rmSync(directory, { recursive: true, force: true });
    }
});

test("a changed custom endpoint becomes a shipped endpoint override", () => {
    const { directory, path } = fixture(baseConfig({
        protocol: "openai-chat",
        base_url: "https://proxy.example/v1",
        credential: "api_key",
    }, {
        providers: {
            digitalocean: {
                protocol: "openai-chat",
                base_url: "https://proxy.example/v1",
                credential: "api_key",
            },
            gateway: {
                protocol: "openai-chat",
                base_url: "https://gateway.example/v1",
                credential: "none",
            },
        },
        provider_endpoints: { cerebras: "https://eu.cerebras.example/v1" },
    }));
    try {
        const config = loadVeraConfig({ path });
        expect(config.provider_endpoints).toMatchObject({
            cerebras: "https://eu.cerebras.example/v1",
            digitalocean: "https://proxy.example/v1",
        });
        expect(config.providers?.digitalocean).toBeUndefined();
        expect(config.providers?.gateway).toBeDefined();
    } finally {
        rmSync(directory, { recursive: true, force: true });
    }
});

test("migration refuses custom fields it cannot preserve", () => {
    const { directory, path } = fixture(baseConfig({
        protocol: "openai-chat",
        base_url: "https://inference.do-ai.run/v1",
        credential: "api_key",
        images: true,
    }));
    const before = readFileSync(path, "utf8");
    try {
        expect(() => loadVeraConfig({ path })).toThrow(VeraConfigError);
        expect(() => loadVeraConfig({ path })).toThrow(/digitalocean.*images/);
        expect(readFileSync(path, "utf8")).toBe(before);
    } finally {
        rmSync(directory, { recursive: true, force: true });
    }
});

test("migration normalizes the previously accepted DigitalOcean id", () => {
    const raw = {
        ...baseConfig({
            protocol: "openai-chat",
            base_url: "https://inference.do-ai.run/v1",
            credential: "api_key",
        }),
        providers: {
            " digitalocean ": {
                protocol: "openai-chat",
                base_url: "https://inference.do-ai.run/v1",
                credential: "api_key",
            },
        },
    };
    const { directory, path } = fixture(raw);
    try {
        const config = loadVeraConfig({ path });
        expect(config.provider).toBe("digitalocean");
        expect(JSON.parse(readFileSync(path, "utf8")).providers).toBeUndefined();
    } finally {
        rmSync(directory, { recursive: true, force: true });
    }
});

test("migration accepts the environment key already shipped for DigitalOcean", () => {
    const { directory, path } = fixture(baseConfig({
        protocol: "openai-chat",
        base_url: "https://inference.do-ai.run/v1",
        credential: "api_key",
        api_key_env: "DIGITALOCEAN_API_KEY",
    }));
    try {
        const config = loadVeraConfig({ path });
        expect(config.provider).toBe("digitalocean");
        expect(JSON.parse(readFileSync(path, "utf8")).providers).toBeUndefined();
    } finally {
        rmSync(directory, { recursive: true, force: true });
    }
});

test("@core an equivalent OpenAI declaration migrates only on an explicit load", () => {
    const { directory, path } = fixture(openaiConfig({
        protocol: "openai-chat",
        base_url: "https://api.openai.com/v1",
        credential: "api_key",
    }));
    const before = readFileSync(path, "utf8");
    try {
        expect(loadOptionalEffectiveVeraConfig({ path })?.provider).toBe("openai");
        expect(readFileSync(path, "utf8")).toBe(before);

        const config = loadVeraConfig({ path });
        expect(config.provider).toBe("openai");
        expect(config.providers?.openai).toBeUndefined();
        expect(JSON.parse(readFileSync(path, "utf8")).providers).toBeUndefined();
    } finally {
        rmSync(directory, { recursive: true, force: true });
    }
});

test("an OpenAI declaration from the Responses shape migrates too", () => {
    const { directory, path } = fixture(openaiConfig({
        protocol: "openai-responses",
        base_url: "https://api.openai.com/v1",
        credential: "api_key",
        api_key_env: "OPENAI_API_KEY",
    }));
    try {
        const config = loadVeraConfig({ path });
        expect(config.provider).toBe("openai");
        expect(JSON.parse(readFileSync(path, "utf8")).providers).toBeUndefined();
    } finally {
        rmSync(directory, { recursive: true, force: true });
    }
});

test("a changed OpenAI endpoint becomes a shipped endpoint override", () => {
    const { directory, path } = fixture(openaiConfig({
        protocol: "openai-chat",
        base_url: "https://proxy.example/v1",
        credential: "api_key",
    }, {
        providers: {
            openai: {
                protocol: "openai-chat",
                base_url: "https://proxy.example/v1",
                credential: "api_key",
            },
            gateway: {
                protocol: "openai-chat",
                base_url: "https://gateway.example/v1",
                credential: "none",
            },
        },
    }));
    try {
        const config = loadVeraConfig({ path });
        expect(config.provider_endpoints?.openai).toBe("https://proxy.example/v1");
        expect(config.providers?.openai).toBeUndefined();
        expect(config.providers?.gateway).toBeDefined();
    } finally {
        rmSync(directory, { recursive: true, force: true });
    }
});

test("an OpenAI migration refuses a conflicting endpoint", () => {
    const { directory, path } = fixture(openaiConfig({
        protocol: "openai-chat",
        base_url: "https://api.openai.com/v1",
        credential: "api_key",
    }, { provider_endpoints: { openai: "https://other.example/v1" } }));
    const before = readFileSync(path, "utf8");
    try {
        expect(() => loadVeraConfig({ path })).toThrow(/openai.*conflicts with provider_endpoints\.openai/);
        expect(readFileSync(path, "utf8")).toBe(before);
    } finally {
        rmSync(directory, { recursive: true, force: true });
    }
});

test("an OpenAI migration refuses fields it cannot preserve", () => {
    const { directory, path } = fixture(openaiConfig({
        protocol: "openai-chat",
        base_url: "https://api.openai.com/v1",
        credential: "api_key",
        images: true,
    }));
    try {
        expect(() => loadVeraConfig({ path })).toThrow(/openai.*images/);
    } finally {
        rmSync(directory, { recursive: true, force: true });
    }
});

test("an OpenAI migration refuses a different environment variable", () => {
    const { directory, path } = fixture(openaiConfig({
        protocol: "openai-chat",
        base_url: "https://api.openai.com/v1",
        credential: "api_key",
        api_key_env: "OTHER_OPENAI_KEY",
    }));
    try {
        expect(() => loadVeraConfig({ path })).toThrow(/openai.*api_key_env/);
    } finally {
        rmSync(directory, { recursive: true, force: true });
    }
});

test("an OpenAI migration refuses a protocol the shipped definition does not use", () => {
    const { directory, path } = fixture(openaiConfig({
        protocol: "anthropic-messages",
        base_url: "https://api.openai.com/v1",
        credential: "api_key",
    }));
    try {
        expect(() => loadVeraConfig({ path })).toThrow(/openai.*openai-chat or openai-responses/);
    } finally {
        rmSync(directory, { recursive: true, force: true });
    }
});
