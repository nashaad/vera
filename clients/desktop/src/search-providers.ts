import { isBuiltIn, SearchStore } from "../../../src/core-extensions/web-search/store.ts";
import { createAuthStorage, defaultAuthStoragePath } from "../../../src/providers/auth-storage.ts";
import { extensionDataDirectoryIn } from "../../../src/profile-paths.ts";
import type { VeraSearchProviderInfo } from "../../../src/sdk/extensions.ts";
import {
    MAX_SEARCH_PROVIDER_KEY_CHARS,
    type SearchProviderAction,
    type SearchProviderChoice,
    type SearchProviderRow,
    type SearchProvidersResult,
    type SearchProviderVerifyResult,
    type SearchProvidersState,
} from "../../ui/src/protocol/search-providers.ts";

export const SEARCH_EXTENSION_ID = "vera.web-search";
const PROVIDER_ID_CHARS = 80;
const NOT_RUNNING = "The host is not running. Restart Vera and try again.";
const UNANSWERED = "The host did not answer. Try again.";

/** The host requests this window needs: the loaded providers, and one real search for Verify. */
export interface SearchProviderHost {
    providers(signal: AbortSignal): Promise<readonly VeraSearchProviderInfo[]>;
    verify(id: string, signal: AbortSignal): Promise<number>;
}

// The store the terminal's /search-providers writes: keys in the machine credential store, order and enabled
// state in the extension's profile folder. The host reads both on its next search.
export function createSearchProviderStore(
    home: string,
    registered: readonly VeraSearchProviderInfo[],
): SearchStore<VeraSearchProviderInfo> {
    return new SearchStore(
        extensionDataDirectoryIn(home, SEARCH_EXTENSION_ID),
        () => registered,
        createAuthStorage({ path: defaultAuthStoragePath(home) }),
        process.env,
        {},
    );
}

export function searchProvidersState(store: SearchStore<VeraSearchProviderInfo>): SearchProvidersState {
    return {
        providers: store.providers().map((entry): SearchProviderRow => ({
            id: entry.provider.id,
            label: entry.provider.label,
            requiresKey: entry.provider.requiresKey,
            ...(entry.provider.keyEnv === undefined ? {} : { keyEnv: entry.provider.keyEnv }),
            enabled: entry.enabled,
            keySource: store.keySource(entry.provider),
            removable: isBuiltIn(entry.provider.id),
        })),
        available: store.available().map((provider): SearchProviderChoice => ({
            id: provider.id,
            label: provider.label,
            requiresKey: provider.requiresKey,
            ...(provider.keyEnv === undefined ? {} : { keyEnv: provider.keyEnv }),
            keySource: store.keySource(provider),
        })),
    };
}

export async function readSearchProviders(home: string, host: SearchProviderHost): Promise<SearchProvidersResult> {
    try {
        const registered = await host.providers(AbortSignal.timeout(15_000));
        return { ok: true, state: searchProvidersState(createSearchProviderStore(home, registered)) };
    } catch (error) {
        return { ok: false, reason: failureReason(error, "Could not read the search providers.") };
    }
}

export async function changeSearchProviders(
    home: string,
    host: SearchProviderHost,
    action: SearchProviderAction,
): Promise<SearchProvidersResult> {
    try {
        const registered = await host.providers(AbortSignal.timeout(15_000));
        const store = createSearchProviderStore(home, registered);
        applyAction(store, registered, action);
        return { ok: true, state: searchProvidersState(store) };
    } catch (error) {
        return { ok: false, reason: failureReason(error, "Could not update the search providers.") };
    }
}

export async function verifySearchProvider(host: SearchProviderHost, id: string): Promise<SearchProviderVerifyResult> {
    try {
        return { ok: true, count: await host.verify(id, AbortSignal.timeout(30_000)) };
    } catch (error) {
        return { ok: false, reason: failureReason(error, "Verification failed.") };
    }
}

function applyAction(
    store: SearchStore<VeraSearchProviderInfo>,
    registered: readonly VeraSearchProviderInfo[],
    action: SearchProviderAction,
): void {
    const current = store.providers();
    const at = current.findIndex((entry) => entry.provider.id === action.id);
    const provider = registered.find((entry) => entry.id === action.id);
    if (provider === undefined) throw new Error("The host no longer loads that search provider.");
    switch (action.kind) {
        case "connect": {
            if (at >= 0) throw new Error(`${provider.label} is already connected.`);
            const key = keyArgument(action.key);
            if (key !== undefined) store.saveKey(provider, key);
            else if (provider.requiresKey && store.key(provider) === undefined) throw new Error(`Enter a ${provider.label} API key.`);
            store.save([...current, { provider, enabled: true }]);
            return;
        }
        case "remove": {
            if (at < 0) throw new Error(`${provider.label} is not connected.`);
            if (!isBuiltIn(provider.id)) throw new Error("A provider from an extension leaves when the extension is removed.");
            const updated = [...current];
            updated.splice(at, 1);
            store.save(updated);
            return;
        }
        case "move": {
            if (at < 0) throw new Error(`${provider.label} is not connected.`);
            const target = at + (action.direction === "up" ? -1 : 1);
            if (target < 0 || target >= current.length) return;
            const updated = [...current];
            [updated[at], updated[target]] = [updated[target]!, updated[at]!];
            store.save(updated);
            return;
        }
        case "enable": {
            if (at < 0) throw new Error(`${provider.label} is not connected.`);
            const updated = current.map((entry) => ({ ...entry }));
            updated[at]!.enabled = action.enabled;
            store.save(updated);
            return;
        }
        case "setKey": {
            if (at < 0) throw new Error(`Connect ${provider.label} first.`);
            const key = keyArgument(action.key);
            if (key === undefined) throw new Error("Enter an API key.");
            store.saveKey(provider, key);
            return;
        }
        case "removeKey": {
            if (at < 0) throw new Error(`${provider.label} is not connected.`);
            store.removeKey(provider);
            return;
        }
    }
}

function keyArgument(value: unknown): string | undefined {
    if (typeof value !== "string") return undefined;
    const key = value.trim();
    if (key.length === 0 || key.length > MAX_SEARCH_PROVIDER_KEY_CHARS) return undefined;
    return /[\u0000-\u001f\u007f]/.test(key) ? undefined : key;
}

export function parseSearchProviderAction(value: unknown): SearchProviderAction | undefined {
    if (value === null || typeof value !== "object" || Array.isArray(value)) return undefined;
    const record = value as Record<string, unknown>;
    const id = typeof record.id === "string" && record.id.length > 0 && record.id.length <= PROVIDER_ID_CHARS
        ? record.id
        : undefined;
    if (id === undefined) return undefined;
    switch (record.kind) {
        case "connect":
            if (record.key !== undefined && typeof record.key !== "string") return undefined;
            return { kind: "connect", id, ...(typeof record.key === "string" ? { key: record.key } : {}) };
        case "remove":
        case "removeKey":
            return { kind: record.kind, id };
        case "move":
            if (record.direction !== "up" && record.direction !== "down") return undefined;
            return { kind: "move", id, direction: record.direction };
        case "enable":
            if (typeof record.enabled !== "boolean") return undefined;
            return { kind: "enable", id, enabled: record.enabled };
        case "setKey":
            return typeof record.key === "string" ? { kind: "setKey", id, key: record.key } : undefined;
        default:
            return undefined;
    }
}

function failureReason(error: unknown, fallback: string): string {
    if (!(error instanceof Error)) return fallback;
    if (error.name === "TimeoutError") return UNANSWERED;
    if (/ECONNREFUSED|ENOENT|EPIPE|socket|closed/i.test(error.message)) return NOT_RUNNING;
    return error.message.trim() === "" ? fallback : error.message;
}
