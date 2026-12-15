import { describe, expect, test } from "bun:test";

import {
    DIRECTORY_PAGE_LIMIT,
    parseStoredProviderDirectory,
    projectProviderDirectory,
    searchProviderDirectory,
    shippedProviderDirectory,
} from "../../src/providers/model-directory.ts";

const fixture = {
    upstage: { name: "Upstage", api: "https://api.upstage.ai/v1/solar", npm: "@ai-sdk/openai-compatible", env: ["UPSTAGE_API_KEY"] },
    minimax: { name: "MiniMax", api: "https://api.minimax.io/anthropic/v1", npm: "@ai-sdk/anthropic", env: ["MINIMAX_API_KEY"] },
    bedrock: { name: "Bedrock", npm: "@ai-sdk/amazon-bedrock", env: ["AWS_KEY"] },
    noapi: { name: "No address", npm: "@ai-sdk/openai-compatible", env: [] },
    creds: { name: "Credentials", api: "https://user:pw@example.com/v1", npm: "@ai-sdk/openai-compatible" },
    "Bad Id": { name: "Bad", api: "https://example.com/v1", npm: "@ai-sdk/anthropic" },
    moonshotai: { name: "Moonshot AI", api: "https://api.moonshot.ai/v1", npm: "@ai-sdk/openai-compatible", env: ["MOONSHOT_API_KEY", "2nd"] },
};

describe("provider directory projection", () => {
    test("keeps providers with an address and a supported package, with their name and env names", () => {
        const entries = projectProviderDirectory(fixture);
        expect(entries.map((entry) => entry.id)).toEqual(["upstage", "minimax", "moonshotai"]);
        expect(entries[1]).toEqual({ id: "minimax", name: "MiniMax", api: "https://api.minimax.io/anthropic/v1", protocol: "anthropic-messages", env: ["MINIMAX_API_KEY"] });
        expect(entries[2]?.env).toEqual(["MOONSHOT_API_KEY"]);
    });

    test("a stored entry that fails validation is dropped on read", () => {
        const entries = parseStoredProviderDirectory([
            { id: "ok", name: "OK", api: "https://ok.example/v1", protocol: "openai-chat", env: ["OK_KEY"] },
            { id: "bad", name: "Bad", api: "javascript:alert(1)", protocol: "openai-chat", env: [] },
            { id: "wrong", name: "Wrong", api: "https://w.example/v1", protocol: "openai-responses", env: [] },
        ]);
        expect(entries.map((entry) => entry.id)).toEqual(["ok"]);
    });

    test("the shipped file carries a directory", () => {
        expect(shippedProviderDirectory().length).toBeGreaterThan(20);
    });
});

describe("provider directory search", () => {
    const entries = projectProviderDirectory(fixture);

    test("an empty query returns no matches and counts every entry not excluded", () => {
        expect(searchProviderDirectory(entries, "  ", new Set())).toEqual({ matches: [], total: 3 });
        expect(searchProviderDirectory(entries, "", new Set(["minimax"]))).toEqual({ matches: [], total: 2 });
    });

    test("matches by name or id case-insensitively and reports the match host and first env name", () => {
        const byName = searchProviderDirectory(entries, "MOONSHOT", new Set());
        expect(byName.total).toBe(1);
        expect(byName.matches).toEqual([{
            id: "moonshotai",
            name: "Moonshot AI",
            host: "api.moonshot.ai",
            api: "https://api.moonshot.ai/v1",
            protocol: "openai-chat",
            env: "MOONSHOT_API_KEY",
        }]);
        expect(searchProviderDirectory(entries, "UPSTAGE", new Set()).matches.map((match) => match.id)).toEqual(["upstage"]);
    });

    test("ids Vera already ships or has configured never appear", () => {
        const found = searchProviderDirectory(entries, "a", new Set(["upstage", "minimax"]));
        expect(found.matches.map((match) => match.id)).toEqual(["moonshotai"]);
        expect(found.total).toBe(1);
    });

    test("caps the matches at the page limit and counts the rest", () => {
        const many = Array.from({ length: 45 }, (_, index) => ({
            id: `gateway-${index}`,
            name: `Gateway ${index}`,
            api: `https://g${index}.example/v1`,
            protocol: "openai-chat" as const,
            env: [],
        }));
        const found = searchProviderDirectory(many, "gateway", new Set());
        expect(DIRECTORY_PAGE_LIMIT).toBe(20);
        expect(found.matches).toHaveLength(20);
        expect(found.total).toBe(45);
        expect(found.matches[0]?.env).toBeUndefined();
    });
});
