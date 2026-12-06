import { allModels } from "./catalog.ts";
import type { ModelEntry, ModelSettings } from "./settings.ts";
import type { ProviderStatus } from "../protocol/bridge.ts";

export function discoverModels(settings: ModelSettings | undefined, providers: readonly ProviderStatus[]): readonly ModelEntry[] {
    if (settings === undefined) return [];
    const connected = new Set(providers.filter((provider) => provider.connected && provider.enabled).map((provider) => provider.id));
    return allModels(settings).filter((entry) => entry.available && connected.has(entry.provider));
}

// Orders a model's providers the way Settings lists them, so "first" means the first one a person sees.
export function discoverProviderOrder(entries: readonly ModelEntry[], providerOrder: readonly string[] = []): readonly ModelEntry[] {
    const rank = (provider: string): number => {
        const index = providerOrder.indexOf(provider);
        return index === -1 ? Number.MAX_SAFE_INTEGER : index;
    };
    return [...entries].sort((left, right) => rank(left.provider) - rank(right.provider) || left.provider.localeCompare(right.provider));
}

// A model offered by several connected providers uses the chat's provider when it offers it.
export function discoverProviderChoice(entries: readonly ModelEntry[], currentProvider: string | undefined, providerOrder: readonly string[] = []): string | undefined {
    const ordered = discoverProviderOrder(entries, providerOrder);
    return ordered.find((entry) => entry.provider === currentProvider)?.provider ?? ordered[0]?.provider;
}
