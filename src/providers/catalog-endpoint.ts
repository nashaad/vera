import { envReferenceName } from "../config/env-reference.ts";
import type { ProviderCatalogCacheOptions } from "../model/catalog-cache.ts";
import type { ProviderCatalog } from "../model/catalog-shape.ts";
import { providerEndpointIdentity } from "./config-env-endpoint.ts";
import { isUserProviderUrl, normalizeOllamaHost, providerEndpointUrl } from "./endpoint-url.ts";
import type { ProviderDescriptor } from "./registry.ts";

export function catalogDiscoveryEndpoint(provider: ProviderDescriptor): string | undefined {
    if (provider.behaviorId === "ollama") {
        const host = provider.endpointOverridden === true
            ? provider.baseUrl
            : process.env.OLLAMA_HOST ?? provider.baseUrl;
        return `${normalizeOllamaHost(host ?? "http://127.0.0.1:11434")}/v1/models`;
    }
    if (provider.protocol === "anthropic-messages" && provider.baseUrl !== undefined) {
        return providerEndpointUrl(provider.baseUrl, "/models");
    }
    if (provider.behaviorId === "openrouter" && provider.baseUrl !== undefined) {
        return providerEndpointUrl(provider.baseUrl, "/models");
    }
    if (
        (provider.protocol !== "openai-chat"
            && provider.protocol !== "openai-responses")
        || provider.behaviorId !== undefined
        || provider.discovery?.mode !== "models"
        || provider.baseUrl === undefined
    ) {
        return undefined;
    }
    const discovery = provider.discovery;
    const base = provider.endpointOverridden === true
        ? provider.baseUrl
        : discovery.baseUrl ?? provider.baseUrl;
    const path = provider.endpointOverridden === true
        ? discovery.endpointOverridePath ?? discovery.path
        : discovery.path;
    return providerEndpointUrl(base, path);
}

export function catalogReferenceIdentity(
    provider: ProviderDescriptor,
    options: ProviderCatalogCacheOptions = {},
    saved?: ProviderCatalog,
): string | undefined {
    const raw = provider.baseUrl;
    const variable = raw === undefined ? undefined : envReferenceName(raw);
    if (raw === undefined || variable === undefined) return undefined;
    const reference = provider.behaviorId === "ollama"
        ? raw : catalogDiscoveryEndpoint(provider) ?? providerEndpointUrl(raw, "/models");
    const value = process.env[variable];
    if (value === undefined || value === "" || !isUserProviderUrl(value)) {
        const prefix = `${reference}#`;
        const identity = saved?.endpoint;
        return identity?.startsWith(prefix) && /^[a-f0-9]{64}$/.test(identity.slice(prefix.length))
            ? identity : undefined;
    }
    const endpoint = provider.behaviorId === "ollama" ? value
        : catalogDiscoveryEndpoint({ ...provider, baseUrl: value }) ?? providerEndpointUrl(value, "/models");
    try {
        return providerEndpointIdentity(reference, endpoint, options.cacheDir);
    } catch {
        return undefined;
    }
}

export function catalogMatchesEndpoint(
    provider: ProviderDescriptor,
    snapshot: ProviderCatalog,
    options: ProviderCatalogCacheOptions = {},
): boolean {
    if (provider.baseUrl !== undefined && envReferenceName(provider.baseUrl) !== undefined) {
        const identity = catalogReferenceIdentity(provider, options, snapshot);
        return identity !== undefined && snapshot.endpoint === identity;
    }
    const expected = catalogDiscoveryEndpoint(provider);
    return snapshot.endpoint === undefined || expected === undefined || snapshot.endpoint === expected;
}
