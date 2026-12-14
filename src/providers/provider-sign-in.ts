import { connectedProviderCatalogs, isShippedLocalEndpoint } from "./catalog-state.ts";
import { defaultVeraConfigPath, type VeraConfig } from "../config.ts";
import { loadEffectiveVeraConfig, loadOptionalSetupAwareVeraConfig as loadOptionalVeraConfig } from "../config/effective.ts";
import { fileReadStamp } from "../store/read-cache.ts";
import { createAuthStorage, hasMatchingCredential, type AuthStorage } from "./auth-storage.ts";
import { declarationProtocolFor, type ProviderDeclarationProtocol } from "./definitions.ts";
import { writeProviderCatalogSnapshot } from "../model/catalog-cache.ts";
import type { ProviderCatalog } from "../model/catalog-shape.ts";
import { loadPoolFile } from "../model/pool-file-loader.ts";
import { isCuratedPoolEntry, issueSeverity, providerOf } from "../model/pool-file.ts";
import { loginOpenAICodex } from "./openai-codex-oauth.ts";
import { isSafeProviderId } from "./provider-id.ts";
import { providerEndpointError } from "./read-model-catalog.ts";
import { providerEnabled } from "./provider-enabled.ts";
import { configuredProviders, findConfiguredProvider } from "./registry.ts";
import { discoverProvider, mergedProviderDeclaration, saveProvider, type SaveProviderInput } from "./save-provider.ts";

export interface ProviderSignInStatus {
    readonly id: string;
    readonly name: string;
    readonly methods: readonly ("key" | "browser")[];
    readonly connected: boolean;
    readonly catalog_connected: boolean;
    readonly enabled: boolean;
    readonly connected_by?: "key" | "browser" | "environment" | "none";
    readonly endpoint?: string;
    readonly protocol?: ProviderDeclarationProtocol;
    readonly custom: boolean;
    readonly models_discovered?: number;
}

export interface ProviderSignInOptions {
    readonly configPath?: string;
    readonly cacheDir?: string;
    readonly poolPath?: string;
    readonly authStorage?: AuthStorage;
    readonly env?: Readonly<Record<string, string | undefined>>;
    readonly login?: typeof loginOpenAICodex;
    readonly fetch?: typeof fetch;
}

export interface SetupProviderDraft {
    readonly input: SaveProviderInput;
    readonly stamp: string;
    readonly catalog: ProviderCatalog;
}

export interface ProviderSignInService {
    list(): readonly ProviderSignInStatus[];
    needsSetup(): boolean;
    setupConfig(): VeraConfig | undefined;
    setupDraft(): SetupProviderDraft | undefined;
    setupAuthStorage(): AuthStorage;
    commitSetupConfig(draft: SetupProviderDraft, replace: () => void): void;
    publishSetupDraft(draft: SetupProviderDraft): void;
    save(input: SaveProviderInput & { readonly custom: boolean; readonly reuseExisting?: boolean }): Promise<ProviderSignInStatus>;
    login(provider: string, signal: AbortSignal, onUrl: (url: string) => void): Promise<ProviderSignInStatus>;
}

export function createProviderSignInService(options: ProviderSignInOptions = {}): ProviderSignInService {
    const auth = options.authStorage ?? createAuthStorage();
    const path = options.configPath ?? defaultVeraConfigPath();
    let draft: SetupProviderDraft | undefined;
    const setupDraft = (): SetupProviderDraft | undefined => {
        if (draft !== undefined && (fileReadStamp(path) !== draft.stamp
            || loadEffectiveVeraConfig({ path })?.setupRequired !== true)) draft = undefined;
        return draft;
    };
    const setupConfig = (): VeraConfig | undefined => {
        const config = loadEffectiveVeraConfig({ path })?.config;
        const candidate = setupDraft();
        if (config === undefined || candidate === undefined) return config;
        const { input } = candidate;
        if (input.shipped === true) {
            const endpoints = { ...config.provider_endpoints };
            if (input.restore === true) delete endpoints[input.id];
            else endpoints[input.id] = input.declaration.base_url;
            return { ...config, provider_endpoints: endpoints };
        }
        return { ...config, providers: { ...config.providers, [input.id]: mergedProviderDeclaration(
            input.editing === undefined ? undefined : config.providers?.[input.editing], input.declaration,
        ) } };
    };
    const setupAuthStorage = (): AuthStorage => {
        const candidate = setupDraft();
        const credential = candidate?.input.apiKey === undefined
            ? candidate === undefined ? undefined : auth.getCredential(candidate.input.id)
            : { type: "api_key" as const, key: candidate.input.apiKey };
        return {
            getCredential(provider) {
                return candidate?.input.id === provider ? credential : auth.getCredential(provider);
            },
            setCredential() { throw new Error("Setup credentials are read only"); },
            deleteCredential() { throw new Error("Setup credentials are read only"); },
        };
    };
    const list = (): readonly ProviderSignInStatus[] => {
        const config = setupConfig();
        const candidate = setupDraft();
        const credentials = setupAuthStorage();
        const connected = new Set(connectedProviderCatalogs(config, { authStorage: credentials, cacheDir: options.cacheDir, env: options.env, snapshot: candidate?.catalog }).map((entry) => entry.id));
        return configuredProviders(config).map((provider) => {
            const connectedBy = hasMatchingCredential(credentials, provider.id, provider.credential)
                ? provider.credential === "oauth" ? "browser" as const : "key" as const
                : provider.envVar !== undefined && Boolean((options.env ?? process.env)[provider.envVar]) ? "environment" as const
                    : provider.credential === "none" || provider.credential === "api_key_optional" ? "none" as const : undefined;
            const methods: ("key" | "browser")[] = provider.credential === "oauth" ? ["browser"]
                : provider.credential === "api_key" || provider.credential === "api_key_optional" ? ["key"] : [];
            return {
                id: provider.id, name: provider.label, methods,
                connected: connectedBy !== undefined && (connectedBy !== "none" || connected.has(provider.id)),
                catalog_connected: connected.has(provider.id),
                enabled: providerEnabled(config, provider.id),
                ...(connectedBy === undefined || (connectedBy === "none" && !connected.has(provider.id)) ? {} : { connected_by: connectedBy }),
                ...(safeEndpoint(provider.baseUrl) === undefined ? {} : { endpoint: safeEndpoint(provider.baseUrl) }),
                ...(provider.credential === "oauth" ? {} : { protocol: declarationProtocolFor(provider.protocol) }),
                custom: provider.custom === true,
            };
        });
    };
    const status = (id: string): ProviderSignInStatus => {
        const found = list().find((provider) => provider.id === id);
        if (found === undefined) throw new Error("Unknown provider");
        return found;
    };
    return {
        list,
        setupConfig,
        setupDraft,
        setupAuthStorage,
        commitSetupConfig(candidate, replace) {
            if (candidate !== setupDraft()) throw new Error("Provider connection changed; verify it again.");
            const { id, apiKey } = candidate.input;
            if (apiKey === undefined) return replace();
            const previous = auth.getCredential(id);
            if (previous?.type === "api_key" && previous.key === apiKey) return replace();
            auth.setCredential(id, { type: "api_key", key: apiKey });
            try {
                replace();
            } catch (error) {
                if (previous === undefined) auth.deleteCredential(id);
                else auth.setCredential(id, previous);
                throw error;
            }
        },
        publishSetupDraft(candidate) {
            writeProviderCatalogSnapshot(candidate.catalog, { cacheDir: options.cacheDir });
            if (draft === candidate) draft = undefined;
        },
        needsSetup: () => providerSetupRequired(loadEffectiveVeraConfig({ path })?.config, { authStorage: auth, cacheDir: options.cacheDir, env: options.env, poolPath: options.poolPath }),
        async save(input) {
            if (!isSafeProviderId(input.id) || input.id.length > 128) throw new Error("Invalid provider name");
            const provider = findConfiguredProvider(input.id, setupConfig());
            if (provider === undefined && !input.custom) throw new Error("Unknown provider");
            if (provider !== undefined && input.custom && !provider.custom) throw new Error("Provider name is already in use");
            const stored = input.editing === input.id && input.reuseExisting === true ? auth.getCredential(input.id) : undefined;
            const environmentKey = input.editing === input.id && input.reuseExisting === true && provider?.envVar !== undefined
                ? (options.env ?? process.env)[provider.envVar] : undefined;
            const existingKey = stored?.type === "api_key" ? stored.key : environmentKey;
            const hasExistingKey = Boolean(existingKey);
            if (input.declaration.credential === "api_key" && (input.apiKey === undefined || input.apiKey.trim().length === 0 || input.apiKey.length > 16_384) && !hasExistingKey) throw new Error("Missing API key");
            if (provider !== undefined && provider.credential !== "none" && provider.credential !== "api_key_optional" && input.declaration.credential === "none") throw new Error("This provider requires a key");
            if (provider !== undefined && !provider.custom && (provider.credential === "oauth"
                || declarationProtocolFor(provider.protocol) !== input.declaration.protocol)) throw new Error("Invalid provider protocol");
            if (input.replaces !== undefined && (input.editing !== input.replaces || !findConfiguredProvider(input.replaces, loadOptionalVeraConfig({ path: options.configPath }))?.custom)) throw new Error("Invalid provider replacement");
            const endpointError = providerEndpointError(input.declaration.base_url);
            if (endpointError !== undefined) throw new Error(endpointError);
            const url = new URL(input.declaration.base_url);
            if (url.username || url.password) throw new Error("Endpoint cannot contain credentials");
            if (provider?.fixedEndpoint && provider.baseUrl !== input.declaration.base_url) throw new Error("This provider has a fixed endpoint");
            try {
                const shipped = provider !== undefined && !provider.custom;
                const needsSetup = loadEffectiveVeraConfig({ path })?.setupRequired === true;
                const stamp = needsSetup ? fileReadStamp(path) : undefined;
                if (needsSetup && stamp === undefined) throw new Error("The home config cannot be read. Repair it before setup.");
                const restoredEndpoint = shipped && input.restore === true
                    ? findConfiguredProvider(input.id, undefined)?.baseUrl : undefined;
                if (shipped && input.restore === true && restoredEndpoint === undefined) throw new Error("The provider default endpoint is unavailable.");
                const savedInput = { ...input, shipped, ...(restoredEndpoint === undefined ? {} : {
                    declaration: { ...input.declaration, base_url: restoredEndpoint },
                }) };
                if (needsSetup) {
                    draft = undefined;
                    const result = await discoverProvider(savedInput, auth, loadEffectiveVeraConfig({ path })?.config, {
                        env: options.env, fetch: options.fetch,
                    });
                    if (fileReadStamp(path) !== stamp) throw new Error("The home config changed during setup. Review it and try again.");
                    draft = { input: savedInput, stamp: stamp!, catalog: result.catalog };
                    return { ...status(input.id), models_discovered: result.modelCount };
                }
                draft = undefined;
                const result = await saveProvider(savedInput, auth, { configPath: options.configPath, cacheDir: options.cacheDir, env: options.env, fetch: options.fetch });
                return { ...status(input.id), models_discovered: result.modelCount };
            } catch (error) {
                const message = error instanceof Error ? error.message : "Could not save provider";
                const secret = input.apiKey || existingKey;
                throw new Error(secret ? message.split(secret).join("[redacted]") : message);
            }
        },
        async login(provider, signal, onUrl) {
            if (provider !== "openai-codex") throw new Error("Unknown browser sign-in provider");
            await (options.login ?? loginOpenAICodex)({ authStorage: auth, signal, onAuthorizationUrl: onUrl, openAuthorizationUrl: async () => true });
            return status(provider);
        },
    };
}

function safeEndpoint(value: string | undefined): string | undefined {
    if (value === undefined) return undefined;
    try {
        const url = new URL(value);
        return url.username || url.password || url.search || url.hash ? undefined : value;
    } catch {
        return undefined;
    }
}

export function providerSetupRequired(
    config: (Pick<VeraConfig, "providers" | "provider_endpoints"> & Partial<Pick<VeraConfig, "model" | "provider">>) | undefined,
    options: Parameters<typeof connectedProviderCatalogs>[1] & { readonly poolPath?: string } = {},
): boolean {
    if (config?.model === "") return true;
    const connected = connectedProviderCatalogs(config, options);
    if (connected.length === 0) return true;
    const descriptors = configuredProviders(config);
    if (connected.some(({ id }) => {
        const descriptor = descriptors.find((provider) => provider.id === id);
        return descriptor === undefined || !isShippedLocalEndpoint(descriptor) || config?.provider === id;
    })) return false;
    if (options.poolPath === undefined) return true;
    const pool = loadPoolFile({ userPath: options.poolPath });
    if (pool.issues.some((issue) => issueSeverity(issue) === "error")) return false;
    const ids = new Set(connected.map((provider) => provider.id));
    return !Object.entries(pool.user.models).some(([id, entry]) => {
        const provider = providerOf(id);
        return provider !== undefined && ids.has(provider) && isCuratedPoolEntry(entry);
    });
}
