import { describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { builtInProviders, parseProviderInfo } from "../../src/core-extensions/web-search/providers.ts";
import { SearchStore } from "../../src/core-extensions/web-search/store.ts";
import { createAuthStorage } from "../../src/providers/auth-storage.ts";
import type { VeraSearchProviderInfo } from "../../src/sdk/extensions.ts";
import {
    changeSearchProviders,
    createSearchProviderStore,
    parseSearchProviderAction,
    readSearchProviders,
    searchProvidersState,
    verifySearchProvider,
    type SearchProviderHost,
} from "../../clients/desktop/src/search-providers.ts";

const registered: readonly VeraSearchProviderInfo[] = builtInProviders().map((provider) => ({
    id: provider.id,
    label: provider.label,
    requiresKey: provider.requiresKey,
    ...(provider.keyEnv === undefined ? {} : { keyEnv: provider.keyEnv }),
}));

function fakeHost(overrides: Partial<SearchProviderHost> = {}): SearchProviderHost {
    return {
        providers: async () => registered,
        verify: async () => 2,
        ...overrides,
    };
}

function withHome(run: (home: string) => Promise<void> | void): () => Promise<void> {
    return async () => {
        const home = mkdtempSync(join(tmpdir(), "desktop-search-"));
        try {
            await run(home);
        } finally {
            rmSync(home, { recursive: true, force: true });
        }
    };
}

function authPath(home: string): string {
    return join(home, "machine", "auth.json");
}

function providersPath(home: string): string {
    return join(home, "extension-data", "vera.web-search", "providers.json");
}

function savedCredentials(home: string): Record<string, unknown> {
    if (!existsSync(authPath(home))) return {};
    return (JSON.parse(readFileSync(authPath(home), "utf8")) as { credentials: Record<string, unknown> }).credentials;
}

function savedOrder(home: string): unknown {
    return JSON.parse(readFileSync(providersPath(home), "utf8"));
}

describe("search providers in Settings", () => {
    test("@core connecting Brave with a made-up key saves the key and lists the provider", withHome(async (home) => {
        const result = await changeSearchProviders(home, fakeHost(), { kind: "connect", id: "brave", key: "crow-test-key" });
        expect(result.ok).toBe(true);
        if (!result.ok) return;
        expect(result.state.providers).toEqual([{
            id: "brave",
            label: "Brave",
            requiresKey: true,
            keyEnv: "BRAVE_API_KEY",
            enabled: true,
            keySource: "saved",
            removable: true,
        }]);
        expect(result.state.available.map((provider) => provider.id)).toEqual(["exa"]);
        expect(savedCredentials(home)["vera.web-search/brave"]).toEqual({ type: "api_key", key: "crow-test-key" });
        expect(savedOrder(home)).toEqual({ providers: [{ id: "brave", enabled: true }] });
        expect(readFileSync(providersPath(home), "utf8")).not.toContain("crow-test-key");
    }));

    test("@core order and enabled state hold after reopening, and the terminal's store reads the same files", withHome(async (home) => {
        await changeSearchProviders(home, fakeHost(), { kind: "connect", id: "brave", key: "crow-test-key" });
        await changeSearchProviders(home, fakeHost(), { kind: "connect", id: "exa", key: "exa-test-key" });
        await changeSearchProviders(home, fakeHost(), { kind: "move", id: "brave", direction: "down" });
        const disabled = await changeSearchProviders(home, fakeHost(), { kind: "enable", id: "brave", enabled: false });
        expect(disabled.ok).toBe(true);

        const reopened = await readSearchProviders(home, fakeHost());
        expect(reopened.ok).toBe(true);
        if (!reopened.ok) return;
        expect(reopened.state.providers.map((provider) => [provider.id, provider.enabled, provider.keySource]))
            .toEqual([["exa", true, "saved"], ["brave", false, "saved"]]);

        // The TUI builds its store the same way: the extension's profile folder and the home's auth.json.
        const terminal = new SearchStore(
            join(home, "extension-data", "vera.web-search"),
            () => builtInProviders(),
            createAuthStorage({ path: authPath(home) }),
            {},
        );
        expect(terminal.providers().map((entry) => [entry.provider.id, entry.enabled]))
            .toEqual([["exa", true], ["brave", false]]);
        expect(terminal.credentialSource(registered.find((provider) => provider.id === "brave")!)).toBe("Saved key");
    }));

    test("@core removing the saved key deletes it, and an exported key then applies", withHome(async (home) => {
        await changeSearchProviders(home, fakeHost(), { kind: "connect", id: "brave", key: "crow-test-key" });
        const removed = await changeSearchProviders(home, fakeHost(), { kind: "removeKey", id: "brave" });
        expect(removed.ok).toBe(true);
        if (!removed.ok) return;
        expect(removed.state.providers[0]?.keySource).toBe("missing");
        expect(savedCredentials(home)["vera.web-search/brave"]).toBeUndefined();

        const previous = process.env.BRAVE_API_KEY;
        process.env.BRAVE_API_KEY = "exported-key";
        try {
            const fromEnvironment = await readSearchProviders(home, fakeHost());
            expect(fromEnvironment.ok).toBe(true);
            if (!fromEnvironment.ok) return;
            expect(fromEnvironment.state.providers[0]?.keySource).toBe("environment");
            expect(fromEnvironment.state.providers[0]?.keyEnv).toBe("BRAVE_API_KEY");
        } finally {
            if (previous === undefined) delete process.env.BRAVE_API_KEY;
            else process.env.BRAVE_API_KEY = previous;
        }
    }));

    test("removing a provider keeps its saved key", withHome(async (home) => {
        await changeSearchProviders(home, fakeHost(), { kind: "connect", id: "brave", key: "crow-test-key" });
        const removed = await changeSearchProviders(home, fakeHost(), { kind: "remove", id: "brave" });
        expect(removed.ok).toBe(true);
        if (!removed.ok) return;
        expect(removed.state.providers).toEqual([]);
        expect(removed.state.available.find((provider) => provider.id === "brave")?.keySource).toBe("saved");
        expect(savedCredentials(home)["vera.web-search/brave"]).toEqual({ type: "api_key", key: "crow-test-key" });
        expect(savedOrder(home)).toEqual({ providers: [] });
    }));

    test("@core connecting a keyed provider without a key is refused and writes nothing", withHome(async (home) => {
        const result = await changeSearchProviders(home, fakeHost(), { kind: "connect", id: "brave" });
        expect(result.ok).toBe(false);
        if (result.ok) return;
        expect(result.reason).toContain("Brave API key");
        expect(existsSync(providersPath(home))).toBe(false);
        expect(existsSync(authPath(home))).toBe(false);
    }));

    test("empty, oversized and control-character keys are refused", withHome(async (home) => {
        await changeSearchProviders(home, fakeHost(), { kind: "connect", id: "brave", key: "crow-test-key" });
        for (const key of ["", "   ", "x".repeat(513), "bad\nkey", "bad\u0000key"]) {
            const result = await changeSearchProviders(home, fakeHost(), { kind: "setKey", id: "brave", key });
            expect(result.ok).toBe(false);
        }
        expect(savedCredentials(home)["vera.web-search/brave"]).toEqual({ type: "api_key", key: "crow-test-key" });
        const replaced = await changeSearchProviders(home, fakeHost(), { kind: "setKey", id: "brave", key: "  next-key  " });
        expect(replaced.ok).toBe(true);
        expect(savedCredentials(home)["vera.web-search/brave"]).toEqual({ type: "api_key", key: "next-key" });
    }));

    test("a provider the host no longer loads is refused", withHome(async (home) => {
        const result = await changeSearchProviders(home, fakeHost(), { kind: "connect", id: "unknown", key: "k" });
        expect(result.ok).toBe(false);
        if (result.ok) return;
        expect(result.reason).toContain("no longer loads");
    }));

    test("an unreadable host answer becomes a reason, not a throw", async () => {
        const result = await readSearchProviders(tmpdir(), fakeHost({
            providers: async () => { throw new Error("The host did not answer the extension request"); },
        }));
        expect(result).toEqual({ ok: false, reason: "The host did not answer the extension request" });
        const failed = await readSearchProviders(tmpdir(), fakeHost({
            providers: async () => { throw new Error("connect ENOENT /tmp/vera.sock"); },
        }));
        expect(failed).toEqual({ ok: false, reason: "The host is not running. Restart Vera and try again." });
    });

    test("verify answers the host's result count, or its failure", async () => {
        expect(await verifySearchProvider(fakeHost({ verify: async () => 3 }), "brave")).toEqual({ ok: true, count: 3 });
        expect(await verifySearchProvider(fakeHost({ verify: async () => { throw new Error("Brave search failed with HTTP 401."); } }), "brave"))
            .toEqual({ ok: false, reason: "Brave search failed with HTTP 401." });
    });

    test("the state lists a provider's key source and whether it can be removed", withHome((home) => {
        const store = createSearchProviderStore(home, registered);
        store.saveKey(registered.find((provider) => provider.id === "exa")!, "exa-test-key");
        const state = searchProvidersState(store);
        expect(state.providers).toEqual([{
            id: "exa",
            label: "Exa",
            requiresKey: true,
            keyEnv: "EXA_API_KEY",
            enabled: true,
            keySource: "saved",
            removable: true,
        }]);
    }));
});

describe("search provider actions from the window", () => {
    test("@core accepts the shapes the section sends", () => {
        expect(parseSearchProviderAction({ kind: "connect", id: "brave", key: "k" })).toEqual({ kind: "connect", id: "brave", key: "k" });
        expect(parseSearchProviderAction({ kind: "connect", id: "brave" })).toEqual({ kind: "connect", id: "brave" });
        expect(parseSearchProviderAction({ kind: "move", id: "brave", direction: "down" })).toEqual({ kind: "move", id: "brave", direction: "down" });
        expect(parseSearchProviderAction({ kind: "enable", id: "brave", enabled: false })).toEqual({ kind: "enable", id: "brave", enabled: false });
        expect(parseSearchProviderAction({ kind: "remove", id: "brave" })).toEqual({ kind: "remove", id: "brave" });
        expect(parseSearchProviderAction({ kind: "removeKey", id: "brave" })).toEqual({ kind: "removeKey", id: "brave" });
        expect(parseSearchProviderAction({ kind: "setKey", id: "brave", key: "k" })).toEqual({ kind: "setKey", id: "brave", key: "k" });
    });

    test("refuses anything malformed", () => {
        expect(parseSearchProviderAction(null)).toBeUndefined();
        expect(parseSearchProviderAction("connect")).toBeUndefined();
        expect(parseSearchProviderAction({ kind: "connect" })).toBeUndefined();
        expect(parseSearchProviderAction({ kind: "connect", id: "" })).toBeUndefined();
        expect(parseSearchProviderAction({ kind: "connect", id: "x".repeat(81) })).toBeUndefined();
        expect(parseSearchProviderAction({ kind: "connect", id: "brave", key: 4 })).toBeUndefined();
        expect(parseSearchProviderAction({ kind: "move", id: "brave", direction: "sideways" })).toBeUndefined();
        expect(parseSearchProviderAction({ kind: "enable", id: "brave", enabled: "yes" })).toBeUndefined();
        expect(parseSearchProviderAction({ kind: "setKey", id: "brave" })).toBeUndefined();
        expect(parseSearchProviderAction({ kind: "explode", id: "brave" })).toBeUndefined();
    });

    test("drops provider entries that are not provider info", () => {
        expect(parseProviderInfo([
            { id: "brave", label: "Brave", requiresKey: true, keyEnv: "BRAVE_API_KEY" },
            { id: "exa", label: "Exa", requiresKey: false },
            { id: 4, label: "Broken", requiresKey: true },
            null,
        ])).toEqual([
            { id: "brave", label: "Brave", requiresKey: true, keyEnv: "BRAVE_API_KEY" },
            { id: "exa", label: "Exa", requiresKey: false },
        ]);
        expect(() => parseProviderInfo({})).toThrow("invalid search provider list");
    });
});
