import { describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { builtInProviders, parseProviderInfo, type SearchProviderInfo } from "../../src/core-extensions/web-search/providers.ts";
import { SearchStore } from "../../src/core-extensions/web-search/store.ts";
import { HostConnectionClosedError } from "../../src/host/connection.ts";
import { createAuthStorage } from "../../src/providers/auth-storage.ts";
import { AssignmentStore } from "../../clients/desktop/src/model-assignments/assignment-store.ts";
import {
    changeSearchProviders,
    createSearchProviderStore,
    HostUnreachableError,
    isHostConnectionFailure,
    parseSearchProviderAction,
    readSearchProviders,
    searchProvidersState,
    verifySearchProvider,
    type SearchExtensionConfig,
    type SearchProviderHost,
} from "../../clients/desktop/src/search-providers.ts";

const registered: readonly SearchProviderInfo[] = builtInProviders().map((provider) => ({
    id: provider.id,
    label: provider.label,
    requiresKey: provider.requiresKey,
    ...(provider.keyEnv === undefined ? {} : { keyEnv: provider.keyEnv }),
}));

const noConfig: SearchExtensionConfig = async () => ({});

function fakeHost(overrides: Partial<SearchProviderHost> = {}): SearchProviderHost {
    return {
        providers: async () => registered,
        verify: async () => 2,
        ...overrides,
    };
}

function withHome(run: (home: string) => Promise<void> | void): () => Promise<void> {
    return async () => {
        const brave = process.env.BRAVE_API_KEY;
        const exa = process.env.EXA_API_KEY;
        delete process.env.BRAVE_API_KEY;
        delete process.env.EXA_API_KEY;
        const home = mkdtempSync(join(tmpdir(), "desktop-search-"));
        try {
            await run(home);
        } finally {
            if (brave === undefined) delete process.env.BRAVE_API_KEY;
            else process.env.BRAVE_API_KEY = brave;
            if (exa === undefined) delete process.env.EXA_API_KEY;
            else process.env.EXA_API_KEY = exa;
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

// The desktop reads the extension's config through the same task the other config.json readers use.
function configFrom(home: string): SearchExtensionConfig {
    const store = new AssignmentStore(home);
    return async () => {
        const result = store.readExtensionConfig("vera.web-search");
        if (!result.ok) throw new Error(result.reason);
        return result.config;
    };
}

describe("search providers in Settings", () => {
    test("@core connecting Brave with a made-up key saves the key and lists the provider", withHome(async (home) => {
        const result = await changeSearchProviders(home, fakeHost(), noConfig, { kind: "connect", id: "brave", key: "crow-test-key" });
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
        expect(result.state.hostRunning).toBe(true);
        expect(result.state.keySourcesReported).toBe(false);
        expect(savedCredentials(home)["vera.web-search/brave"]).toEqual({ type: "api_key", key: "crow-test-key" });
        expect(savedOrder(home)).toEqual({ providers: [{ id: "brave", enabled: true }] });
        expect(readFileSync(providersPath(home), "utf8")).not.toContain("crow-test-key");
    }));

    test("@core order and enabled state hold after reopening, and the terminal's store reads the same files", withHome(async (home) => {
        await changeSearchProviders(home, fakeHost(), noConfig, { kind: "connect", id: "brave", key: "crow-test-key" });
        await changeSearchProviders(home, fakeHost(), noConfig, { kind: "connect", id: "exa", key: "exa-test-key" });
        await changeSearchProviders(home, fakeHost(), noConfig, { kind: "move", id: "brave", direction: "down" });
        const disabled = await changeSearchProviders(home, fakeHost(), noConfig, { kind: "enable", id: "brave", enabled: false });
        expect(disabled.ok).toBe(true);

        const reopened = await readSearchProviders(home, fakeHost(), noConfig);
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

    test("@core removing the saved key deletes it, and the desktop never reads its own environment", withHome(async (home) => {
        await changeSearchProviders(home, fakeHost(), noConfig, { kind: "connect", id: "brave", key: "crow-test-key" });
        const removed = await changeSearchProviders(home, fakeHost(), noConfig, { kind: "removeKey", id: "brave" });
        expect(removed.ok).toBe(true);
        if (!removed.ok) return;
        expect(removed.state.providers[0]?.keySource).toBe("missing");
        expect(savedCredentials(home)["vera.web-search/brave"]).toBeUndefined();

        // An exported key belongs to the host. The desktop must not claim one from its own environment.
        process.env.BRAVE_API_KEY = "exported-key";
        const reopened = await readSearchProviders(home, fakeHost(), noConfig);
        expect(reopened.ok).toBe(true);
        if (!reopened.ok) return;
        expect(reopened.state.providers[0]?.keySource).toBe("missing");
    }));

    test("@core the host-down view keeps a saved extension provider visible", withHome(async (home) => {
        mkdirSync(join(home, "extension-data", "vera.web-search"), { recursive: true });
        writeFileSync(providersPath(home), JSON.stringify({ providers: [
            { id: "brave", enabled: true },
            { id: "example.duckduckgo-search", enabled: true },
        ] }));
        const down = fakeHost({ providers: async () => { throw new HostUnreachableError(); } });
        const result = await readSearchProviders(home, down, noConfig);
        expect(result.ok).toBe(true);
        if (!result.ok) return;
        expect(result.state.hostRunning).toBe(false);
        expect(result.state.providers.map((provider) => provider.id)).toEqual(["brave", "example.duckduckgo-search"]);
    }));

    test("@core an offline saved extension provider uses the label the host last reported", withHome(async (home) => {
        mkdirSync(join(home, "extension-data", "vera.web-search"), { recursive: true });
        writeFileSync(providersPath(home), JSON.stringify({ providers: [
            { id: "brave", enabled: true },
            { id: "example.duckduckgo-search", enabled: true },
        ] }));
        const online = fakeHost({ providers: async () => [
            ...registered,
            { id: "example.duckduckgo-search", label: "DuckDuckGo", requiresKey: false, keySource: "none" as const },
        ] });
        await readSearchProviders(home, online, noConfig);
        const down = fakeHost({ providers: async () => { throw new HostUnreachableError(); } });
        const result = await readSearchProviders(home, down, noConfig);
        expect(result.ok).toBe(true);
        if (!result.ok) return;
        expect(result.state.providers.map((provider) => [provider.id, provider.label])).toEqual([
            ["brave", "Brave"],
            ["example.duckduckgo-search", "DuckDuckGo"],
        ]);
    }));

    test("@core removing a saved key re-reads the host's source", withHome(async (home) => {
        await changeSearchProviders(home, fakeHost(), noConfig, { kind: "connect", id: "brave", key: "crow-test-key" });
        let round = 0;
        const reporting = fakeHost({
            providers: async () => {
                const keySource = round++ === 0 ? "saved" as const : "missing" as const;
                return registered.map((provider) => ({ ...provider, keySource }));
            },
        });
        const removed = await changeSearchProviders(home, reporting, noConfig, { kind: "removeKey", id: "brave" });
        expect(removed.ok).toBe(true);
        if (!removed.ok) return;
        expect(removed.state.providers[0]?.keySource).toBe("missing");
        expect(round).toBe(2);
    }));

    test("@core a host environment key counts as a connected provider and survives connecting another", withHome(async (home) => {
        let round = 0;
        const withEnvKey = fakeHost({
            providers: async () => {
                const exaSource = round++ < 2 ? "missing" as const : "saved" as const;
                return registered.map((provider) => ({
                    ...provider,
                    keySource: provider.id === "brave" ? "environment" as const : exaSource,
                }));
            },
        });
        const read = await readSearchProviders(home, withEnvKey, noConfig);
        expect(read.ok).toBe(true);
        if (!read.ok) return;
        expect(read.state.providers.map((provider) => [provider.id, provider.keySource])).toEqual([["brave", "environment"]]);
        expect(read.state.available.map((provider) => provider.id)).toEqual(["exa"]);

        const connected = await changeSearchProviders(home, withEnvKey, noConfig, { kind: "connect", id: "exa", key: "exa-test-key" });
        expect(connected.ok).toBe(true);
        if (!connected.ok) return;
        expect(connected.state.providers.map((provider) => [provider.id, provider.keySource]))
            .toEqual([["brave", "environment"], ["exa", "saved"]]);
        expect(connected.state.keySourcesReported).toBe(true);
        expect(savedCredentials(home)["vera.web-search/brave"]).toBeUndefined();
        expect(savedOrder(home)).toEqual({ providers: [{ id: "brave", enabled: true }, { id: "exa", enabled: true }] });
    }));

    test("@core a failed key-source refresh is reported as not reported, not as the old source", withHome(async (home) => {
        await changeSearchProviders(home, fakeHost(), noConfig, { kind: "connect", id: "brave", key: "first-key" });
        let calls = 0;
        const flaky = fakeHost({
            providers: async () => {
                calls++;
                if (calls > 1) throw new Error("socket hang up");
                return registered.map((provider) => ({ ...provider, keySource: "missing" as const }));
            },
        });
        const result = await changeSearchProviders(home, flaky, noConfig, { kind: "setKey", id: "brave", key: "crow-test-key" });
        expect(result.ok).toBe(true);
        if (!result.ok) return;
        expect(result.state.keySourcesReported).toBe(false);
        expect(result.state.providers[0]?.keySource).toBe("saved");
    }));

    test("@core a connected provider's host-reported source wins over the saved key", withHome(async (home) => {
        await changeSearchProviders(home, fakeHost(), noConfig, { kind: "connect", id: "brave", key: "crow-test-key" });
        const reported = fakeHost({
            providers: async () => registered.map((provider) => ({ ...provider, keySource: "saved" as const })),
        });
        const result = await readSearchProviders(home, reported, noConfig);
        expect(result.ok).toBe(true);
        if (!result.ok) return;
        expect(result.state.providers.map((provider) => provider.keySource)).toEqual(["saved"]);
        expect(result.state.keySourcesReported).toBe(true);
    }));

    test("removing a provider keeps its saved key", withHome(async (home) => {
        await changeSearchProviders(home, fakeHost(), noConfig, { kind: "connect", id: "brave", key: "crow-test-key" });
        const removed = await changeSearchProviders(home, fakeHost(), noConfig, { kind: "remove", id: "brave" });
        expect(removed.ok).toBe(true);
        if (!removed.ok) return;
        expect(removed.state.providers).toEqual([]);
        expect(removed.state.available.find((provider) => provider.id === "brave")?.keySource).toBe("saved");
        expect(savedCredentials(home)["vera.web-search/brave"]).toEqual({ type: "api_key", key: "crow-test-key" });
        expect(savedOrder(home)).toEqual({ providers: [] });
    }));

    test("@core connecting a keyed provider without a key is refused and writes nothing", withHome(async (home) => {
        const result = await changeSearchProviders(home, fakeHost(), noConfig, { kind: "connect", id: "brave" });
        expect(result.ok).toBe(false);
        if (result.ok) return;
        expect(result.reason).toBe("Enter a Brave API key.");
        expect(existsSync(providersPath(home))).toBe(false);
        expect(existsSync(authPath(home))).toBe(false);
    }));

    test("@core a desktop export does not satisfy a host that reports no key", withHome(async (home) => {
        process.env.BRAVE_API_KEY = "desktop-only-export";
        const reporting = fakeHost({
            providers: async () => registered.map((provider) => ({
                ...provider,
                keySource: "missing" as const,
            })),
        });
        const result = await changeSearchProviders(home, reporting, noConfig, { kind: "connect", id: "brave" });
        expect(result).toEqual({ ok: false, reason: "Enter a Brave API key." });
        expect(savedCredentials(home)["vera.web-search/brave"]).toBeUndefined();
        expect(existsSync(providersPath(home))).toBe(false);
    }));

    test("@core an invalid key is reported even when the host has an environment key", withHome(async (home) => {
        const reporting = fakeHost({
            providers: async () => registered.map((provider) => ({
                ...provider,
                keySource: provider.id === "brave" ? "environment" as const : "missing" as const,
            })),
        });
        // The environment key connects Brave, so Set key is the action the screen offers.
        const long = await changeSearchProviders(home, reporting, noConfig, { kind: "setKey", id: "brave", key: "x".repeat(600) });
        expect(long).toEqual({ ok: false, reason: "The API key is longer than 512 characters." });
        const control = await changeSearchProviders(home, reporting, noConfig, { kind: "setKey", id: "brave", key: "bad\nkey" });
        expect(control).toEqual({ ok: false, reason: "The API key contains control characters." });
        expect(savedCredentials(home)["vera.web-search/brave"]).toBeUndefined();
    }));

    test("empty, oversized and control-character keys are refused with their own reasons", withHome(async (home) => {
        await changeSearchProviders(home, fakeHost(), noConfig, { kind: "connect", id: "brave", key: "crow-test-key" });
        const empty = await changeSearchProviders(home, fakeHost(), noConfig, { kind: "setKey", id: "brave", key: "   " });
        expect(empty).toEqual({ ok: false, reason: "Enter an API key." });
        const long = await changeSearchProviders(home, fakeHost(), noConfig, { kind: "setKey", id: "brave", key: "x".repeat(513) });
        expect(long).toEqual({ ok: false, reason: "The API key is longer than 512 characters." });
        const control = await changeSearchProviders(home, fakeHost(), noConfig, { kind: "setKey", id: "brave", key: "bad\nkey" });
        expect(control).toEqual({ ok: false, reason: "The API key contains control characters." });
        const nul = await changeSearchProviders(home, fakeHost(), noConfig, { kind: "setKey", id: "brave", key: "bad\u0000key" });
        expect(nul).toEqual({ ok: false, reason: "The API key contains control characters." });
        const connectLong = await changeSearchProviders(home, fakeHost(), noConfig, { kind: "connect", id: "exa", key: "x".repeat(600) });
        expect(connectLong).toEqual({ ok: false, reason: "The API key is longer than 512 characters." });
        expect(savedCredentials(home)["vera.web-search/brave"]).toEqual({ type: "api_key", key: "crow-test-key" });
        const replaced = await changeSearchProviders(home, fakeHost(), noConfig, { kind: "setKey", id: "brave", key: "  next-key  " });
        expect(replaced.ok).toBe(true);
        expect(savedCredentials(home)["vera.web-search/brave"]).toEqual({ type: "api_key", key: "next-key" });
    }));

    test("a provider the host no longer loads is refused", withHome(async (home) => {
        const result = await changeSearchProviders(home, fakeHost(), noConfig, { kind: "connect", id: "unknown", key: "k" });
        expect(result.ok).toBe(false);
        if (result.ok) return;
        expect(result.reason).toContain("no longer loads");
    }));

    test("Connect lists Exa first, and the fallback order is unchanged", withHome(async (home) => {
        const result = await readSearchProviders(home, fakeHost(), noConfig);
        expect(result.ok).toBe(true);
        if (!result.ok) return;
        expect(result.state.providers).toEqual([]);
        expect(result.state.available.map((provider) => provider.id)).toEqual(["exa", "brave"]);
        await changeSearchProviders(home, fakeHost(), noConfig, { kind: "connect", id: "brave", key: "crow-test-key" });
        await changeSearchProviders(home, fakeHost(), noConfig, { kind: "connect", id: "exa", key: "exa-test-key" });
        const ordered = await readSearchProviders(home, fakeHost(), noConfig);
        expect(ordered.ok).toBe(true);
        if (!ordered.ok) return;
        expect(ordered.state.providers.map((provider) => provider.id)).toEqual(["brave", "exa"]);
    }));

    test("@core the desktop applies the extension config from the selected home", withHome(async (home) => {
        const extension = join(home, "example-extension");
        mkdirSync(extension);
        writeFileSync(join(extension, "vera.extension.json"), JSON.stringify({
            id: "vera.web-search",
            version: "0.1.0",
            sdk: "1",
            entrypoint: "./extension.ts",
            capabilities: [],
        }));
        writeFileSync(join(extension, "extension.ts"), "");
        writeFileSync(join(home, "config.json"), JSON.stringify({
            schema_version: 1,
            model: "stub/example-model",
            extensions: [{ path: extension, config: { providers: ["exa", "brave"] } }],
        }));

        const result = await readSearchProviders(home, fakeHost(), configFrom(home));
        expect(result.ok).toBe(true);
        if (!result.ok) return;
        expect(result.state.providers.map((provider) => provider.id)).toEqual(["exa", "brave"]);
        expect(result.state.available).toEqual([]);
    }));

    test("@core an unparsable config.json leaves saved providers and keys visible", withHome(async (home) => {
        await changeSearchProviders(home, fakeHost(), noConfig, { kind: "connect", id: "brave", key: "crow-test-key" });
        writeFileSync(join(home, "config.json"), "{ not json");
        const result = await readSearchProviders(home, fakeHost(), configFrom(home));
        expect(result.ok).toBe(true);
        if (!result.ok) return;
        expect(result.state.providers.map((provider) => [provider.id, provider.keySource])).toEqual([["brave", "saved"]]);
        expect(result.state.available.map((provider) => provider.id)).toEqual(["exa"]);
        expect(savedCredentials(home)["vera.web-search/brave"]).toEqual({ type: "api_key", key: "crow-test-key" });
        expect(savedOrder(home)).toEqual({ providers: [{ id: "brave", enabled: true }] });
    }));

    test("a store file error says what failed instead of blaming the host", withHome(async (home) => {
        mkdirSync(join(home, "extension-data", "vera.web-search"), { recursive: true });
        writeFileSync(providersPath(home), "{ not json");
        const result = await readSearchProviders(home, fakeHost(), noConfig);
        expect(result).toEqual({ ok: false, reason: "Could not read saved search providers." });
    }));

    test("an unreadable host answer becomes a reason, not a throw", async () => {
        const result = await readSearchProviders(tmpdir(), fakeHost({
            providers: async () => { throw new Error("The host did not answer the extension request"); },
        }), noConfig);
        expect(result).toEqual({ ok: false, reason: "The host did not answer the extension request" });
    });

    test("verify answers the host's result count, or its own failure", async () => {
        expect(await verifySearchProvider(fakeHost({ verify: async () => 3 }), "brave")).toEqual({ ok: true, count: 3 });
        expect(await verifySearchProvider(fakeHost({ verify: async () => { throw new Error("Brave search failed with HTTP 401."); } }), "brave"))
            .toEqual({ ok: false, reason: "Brave search failed with HTTP 401." });
    });

    test("a provider error that mentions a socket is still the provider's own answer", async () => {
        const failed = await verifySearchProvider(fakeHost({
            verify: async () => { throw new Error("Exa search request failed: socket hang up"); },
        }), "exa");
        expect(failed).toEqual({ ok: false, reason: "Exa search request failed: socket hang up" });
    });

    test("the state lists a provider's key source and whether it can be removed", withHome((home) => {
        const store = createSearchProviderStore(home, registered, {});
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

describe("search providers with the host down", () => {
    test("@core falls back to saved keys and says the host is not running", withHome(async (home) => {
        await changeSearchProviders(home, fakeHost(), noConfig, { kind: "connect", id: "brave", key: "crow-test-key" });
        const down = fakeHost({ providers: async () => { throw new HostUnreachableError(); } });
        const result = await readSearchProviders(home, down, noConfig);
        expect(result.ok).toBe(true);
        if (!result.ok) return;
        expect(result.state.hostRunning).toBe(false);
        expect(result.state.keySourcesReported).toBe(false);
        expect(result.state.providers.map((provider) => [provider.id, provider.keySource])).toEqual([["brave", "saved"]]);
        expect(result.state.available.map((provider) => [provider.id, provider.keySource]))
            .toEqual([["exa", "missing"]]);
    }));

    test("a change with the host down is refused as not running", withHome(async (home) => {
        const down = fakeHost({ providers: async () => { throw new HostUnreachableError(); } });
        const result = await changeSearchProviders(home, down, noConfig, { kind: "connect", id: "brave", key: "k" });
        expect(result).toEqual({ ok: false, reason: "The host is not running. Restart Vera and try again." });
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

    test("classifies only host connection failures as unreachable", () => {
        expect(isHostConnectionFailure(new HostConnectionClosedError(false))).toBe(true);
        for (const code of ["ECONNREFUSED", "ENOENT", "EPIPE", "ECONNRESET"]) {
            expect(isHostConnectionFailure(Object.assign(new Error("failed"), { code }))).toBe(true);
        }
        expect(isHostConnectionFailure(new Error("host connection deadline exceeded"))).toBe(true);
        expect(isHostConnectionFailure(new Error("socket hang up"))).toBe(false);
        expect(isHostConnectionFailure(new Error("connect ECONNREFUSED 127.0.0.1:1"))).toBe(false);
        const timeout = new Error("timed out");
        timeout.name = "TimeoutError";
        expect(isHostConnectionFailure(timeout)).toBe(false);
        const abort = new Error("aborted");
        abort.name = "AbortError";
        expect(isHostConnectionFailure(abort)).toBe(false);
        expect(isHostConnectionFailure("host connection")).toBe(false);
    });

    test("drops provider entries that are not provider info", () => {
        expect(parseProviderInfo([
            { id: "brave", label: "Brave", requiresKey: true, keyEnv: "BRAVE_API_KEY", keySource: "environment" },
            { id: "exa", label: "Exa", requiresKey: false },
            { id: 4, label: "Broken", requiresKey: true },
            null,
        ])).toEqual([
            { id: "brave", label: "Brave", requiresKey: true, keyEnv: "BRAVE_API_KEY", keySource: "environment" },
            { id: "exa", label: "Exa", requiresKey: false },
        ]);
        expect(parseProviderInfo([{ id: "brave", label: "Brave", requiresKey: true, keySource: "elsewhere" }]))
            .toEqual([{ id: "brave", label: "Brave", requiresKey: true }]);
        expect(() => parseProviderInfo({})).toThrow("invalid search provider list");
    });
});
