import type { ProviderCatalog } from "../model/catalog-shape.ts";
import { normalizeOllamaHost, providerEndpointUrl } from "./endpoint-url.ts";
import type { ProviderDescriptor } from "./registry.ts";

export function catalogDiscoveryEndpoint(provider: ProviderDescriptor): string | undefined {
    if (provider.behaviorId === "ollama") {
        const host = provider.endpointOverridden === true
            ? provider.baseUrl
            : process.env.OLLAMA_HOST ?? provider.baseUrl;
        return `${normalizeOllamaHost(host ?? "http://127.0.0.1:11434")}/v1/models`;
    }
    if (provider.protocol === "anthropic-messages" && provider.baseUrl !== undefined) {
        return `${provider.baseUrl.replace(/\/+$/, "")}/models`;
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

export function catalogMatchesEndpoint(provider: ProviderDescriptor, snapshot: ProviderCatalog): boolean {
    const expected = catalogDiscoveryEndpoint(provider);
    return snapshot.endpoint === undefined || expected === undefined || snapshot.endpoint === expected;
}
