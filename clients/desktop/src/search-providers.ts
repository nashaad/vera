import { builtInProviders, type SearchProviderInfo } from "../../../src/core-extensions/web-search/providers.ts";
import {
    environmentKeyIds,
    isBuiltIn,
    reportedKeySources,
    SearchStore,
    type SearchKeySource,
} from "../../../src/core-extensions/web-search/store.ts";
import { HostConnectionClosedError } from "../../../src/host/connection.ts";
import { createAuthStorage, defaultAuthStoragePath } from "../../../src/providers/auth-storage.ts";
import { extensionDataDirectoryIn } from "../../../src/profile-paths.ts";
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
// Connect lists Exa first; the fallback order of a fresh install stays Brave, then Exa.
const CHOICE_ORDER: Readonly<Record<string, number>> = { exa: 0, brave: 1 };

/** The host requests this window needs: the loaded providers, and one real search for Verify. */
export interface SearchProviderHost {
    providers(signal: AbortSignal): Promise<readonly SearchProviderInfo[]>;
    verify(id: string, signal: AbortSignal): Promise<number>;
}

/** Reads the config the host passes this extension, from the home the window selected. */
export type SearchExtensionConfig = () => Promise<unknown>;

/** A connection failure rather than an answer: the host is not running, so nothing it knows is available. */
export class HostUnreachableError extends Error {
    constructor() {
        super(NOT_RUNNING);
        this.name = "HostUnreachableError";
    }
}

// The store the terminal's /search-providers writes: keys in the machine credential store, order and enabled
// state in the extension's profile folder. The host reads both on its next search. The desktop never reads its
// own environment: an exported key belongs to the host, and the host reports where it found the key.
export function createSearchProviderStore(
    home: string,
    registered: readonly SearchProviderInfo[],
    config: unknown,
): SearchStore<SearchProviderInfo> {
    return new SearchStore(
        extensionDataDirectoryIn(home, SEARCH_EXTENSION_ID),
        () => registered,
        createAuthStorage({ path: defaultAuthStoragePath(home) }),
        {},
        config,
    );
}

// Provider labels the host reported for this home; an offline read can still name a saved extension provider.
let lastKnownLabels: { readonly home: string; readonly labels: ReadonlyMap<string, string> } | undefined;

export interface SearchProvidersOrigin {
    readonly hostRunning: boolean;
    // The host reported where each key comes from. An older host omits it.
    readonly keySourcesReported: boolean;
    readonly keySources?: ReadonlyMap<string, SearchKeySource>;
}

export function searchProvidersState(
    store: SearchStore<SearchProviderInfo>,
    origin: SearchProvidersOrigin = { hostRunning: true, keySourcesReported: false },
): SearchProvidersState {
    const environmentKeys = environmentKeyIds(origin.keySources);
    const keySource = (provider: SearchProviderInfo): SearchKeySource =>
        origin.keySources?.get(provider.id) ?? store.keySource(provider);
    return {
        providers: store.providers(environmentKeys, origin.keySources).map((entry): SearchProviderRow => ({
            id: entry.provider.id,
            label: entry.provider.label,
            requiresKey: entry.provider.requiresKey,
            ...(entry.provider.keyEnv === undefined ? {} : { keyEnv: entry.provider.keyEnv }),
            enabled: entry.enabled,
            keySource: keySource(entry.provider),
            removable: isBuiltIn(entry.provider.id),
        })),
        available: store.available(environmentKeys, origin.keySources)
            .map((provider): SearchProviderChoice => ({
                id: provider.id,
                label: provider.label,
                requiresKey: provider.requiresKey,
                ...(provider.keyEnv === undefined ? {} : { keyEnv: provider.keyEnv }),
                keySource: keySource(provider),
            }))
            .sort((left, right) => (CHOICE_ORDER[left.id] ?? 2) - (CHOICE_ORDER[right.id] ?? 2)),
        hostRunning: origin.hostRunning,
        keySourcesReported: origin.keySourcesReported,
    };
}

export async function readSearchProviders(
    home: string,
    host: SearchProviderHost,
    config: SearchExtensionConfig,
): Promise<SearchProvidersResult> {
    try {
        const extensionConfig = await extensionConfigOrEmpty(config);
        let registered: readonly SearchProviderInfo[];
        let origin: SearchProvidersOrigin;
        try {
            registered = await host.providers(AbortSignal.timeout(15_000));
            origin = originOf(registered);
            rememberLabels(home, registered);
        } catch (error) {
            if (!(error instanceof HostUnreachableError)) throw error;
            registered = offlineProviders(home, extensionConfig, knownLabelsIn(home));
            origin = { hostRunning: false, keySourcesReported: false };
        }
        return { ok: true, state: searchProvidersState(createSearchProviderStore(home, registered, extensionConfig), origin) };
    } catch (error) {
        return { ok: false, reason: failureReason(error, "Could not read the search providers.") };
    }
}

// Without the host, the saved ids are the only list of extra providers; labels are known only from an earlier read.
function offlineProviders(
    home: string,
    config: unknown,
    labels: ReadonlyMap<string, string> | undefined,
): readonly SearchProviderInfo[] {
    const builtIns = builtInProviders().map((provider): SearchProviderInfo => ({
        id: provider.id,
        label: provider.label,
        requiresKey: provider.requiresKey,
        ...(provider.keyEnv === undefined ? {} : { keyEnv: provider.keyEnv }),
    }));
    const saved = createSearchProviderStore(home, [], config).savedChoices() ?? [];
    const known = new Set(builtIns.map((provider) => provider.id));
    return [
        ...builtIns,
        ...saved.flatMap((choice): SearchProviderInfo[] => known.has(choice.id)
            ? []
            : [{ id: choice.id, label: labels?.get(choice.id) ?? choice.id, requiresKey: false }]),
    ];
}

async function extensionConfigOrEmpty(config: SearchExtensionConfig): Promise<unknown> {
    try { return await config(); }
    catch (error) {
        // An unparsable config.json leaves the saved providers and keys usable.
        if (error instanceof Error && error.message.startsWith("config.json could not be read")) return {};
        throw error;
    }
}

function rememberLabels(home: string, providers: readonly SearchProviderInfo[]): void {
    lastKnownLabels = { home, labels: new Map(providers.map((provider) => [provider.id, provider.label])) };
}

function knownLabelsIn(home: string): ReadonlyMap<string, string> | undefined {
    return lastKnownLabels?.home === home ? lastKnownLabels.labels : undefined;
}

export async function changeSearchProviders(
    home: string,
    host: SearchProviderHost,
    config: SearchExtensionConfig,
    action: SearchProviderAction,
): Promise<SearchProvidersResult> {
    try {
        const registered = await host.providers(AbortSignal.timeout(15_000));
        const origin = originOf(registered);
        rememberLabels(home, registered);
        const store = createSearchProviderStore(home, registered, await extensionConfigOrEmpty(config));
        applyAction(store, registered, origin.keySources, action);
        return { ok: true, state: searchProvidersState(store, await originAfterKeyChange(host, action, origin)) };
    } catch (error) {
        return { ok: false, reason: failureReason(error, "Could not update the search providers.") };
    }
}

// A saved key can hide an environment key, so only the host can say what is left after a key action.
async function originAfterKeyChange(
    host: SearchProviderHost,
    action: SearchProviderAction,
    before: SearchProvidersOrigin,
): Promise<SearchProvidersOrigin> {
    if (action.kind !== "connect" && action.kind !== "setKey" && action.kind !== "removeKey") return before;
    try {
        return originOf(await host.providers(AbortSignal.timeout(15_000)));
    } catch (error) {
        // The host answered once, so it is running; it just cannot say where the keys now come from.
        return error instanceof HostUnreachableError
            ? { hostRunning: false, keySourcesReported: false }
            : { hostRunning: true, keySourcesReported: false };
    }
}

export async function verifySearchProvider(host: SearchProviderHost, id: string): Promise<SearchProviderVerifyResult> {
    try {
        return { ok: true, count: await host.verify(id, AbortSignal.timeout(30_000)) };
    } catch (error) {
        return { ok: false, reason: failureReason(error, "Verification failed.") };
    }
}

function originOf(registered: readonly SearchProviderInfo[]): SearchProvidersOrigin {
    const keySources = reportedKeySources(registered);
    return keySources === undefined
        ? { hostRunning: true, keySourcesReported: false }
        : { hostRunning: true, keySourcesReported: true, keySources };
}

function applyAction(
    store: SearchStore<SearchProviderInfo>,
    registered: readonly SearchProviderInfo[],
    keySources: ReadonlyMap<string, SearchKeySource> | undefined,
    action: SearchProviderAction,
): void {
    const current = store.providers(environmentKeyIds(keySources), keySources);
    const at = current.findIndex((entry) => entry.provider.id === action.id);
    const provider = registered.find((entry) => entry.id === action.id);
    if (provider === undefined) throw new Error("The host no longer loads that search provider.");
    switch (action.kind) {
        case "connect": {
            if (at >= 0) throw new Error(`${provider.label} is already connected.`);
            const key = keyArgument(action.key);
            if (key !== undefined && "reason" in key) throw new Error(key.reason);
            if (key !== undefined) store.saveKey(provider, key.key);
            else if (provider.requiresKey && !hasKey(store, provider, keySources)) {
                throw new Error(`Enter a ${provider.label} API key.`);
            }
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
            if ("reason" in key) throw new Error(key.reason);
            store.saveKey(provider, key.key);
            return;
        }
        case "removeKey": {
            if (at < 0) throw new Error(`${provider.label} is not connected.`);
            store.removeKey(provider);
            return;
        }
    }
}

// The saved key is in this home; an environment key belongs to the host and only the host can report it.
function hasKey(
    store: SearchStore<SearchProviderInfo>,
    provider: SearchProviderInfo,
    keySources: ReadonlyMap<string, SearchKeySource> | undefined,
): boolean {
    if (keySources === undefined) return store.key(provider) !== undefined;
    const source = keySources.get(provider.id);
    return source === "saved" || source === "environment";
}

type KeyArgument = { readonly key: string } | { readonly reason: string };

function keyArgument(value: unknown): KeyArgument | undefined {
    if (typeof value !== "string") return undefined;
    const key = value.trim();
    if (key.length === 0) return { reason: "Enter an API key." };
    if (key.length > MAX_SEARCH_PROVIDER_KEY_CHARS) {
        return { reason: `The API key is longer than ${MAX_SEARCH_PROVIDER_KEY_CHARS} characters.` };
    }
    if (/[\u0000-\u001f\u007f]/.test(key)) return { reason: "The API key contains control characters." };
    return { key };
}

// Only a failure to reach or keep the host means the host is not running; a provider's own error is its answer.
export function isHostConnectionFailure(error: unknown): boolean {
    if (error instanceof HostConnectionClosedError) return true;
    if (!(error instanceof Error)) return false;
    if (error.name === "TimeoutError" || error.name === "AbortError") return false;
    const code = (error as NodeJS.ErrnoException).code;
    if (code === "ECONNREFUSED" || code === "ENOENT" || code === "EPIPE" || code === "ECONNRESET") return true;
    return error.message.startsWith("host connection");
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
    if (error instanceof HostUnreachableError) return NOT_RUNNING;
    if (error.name === "TimeoutError") return UNANSWERED;
    return error.message.trim() === "" ? fallback : error.message;
}
