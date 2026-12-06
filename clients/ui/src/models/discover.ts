import { allModels } from "./catalog.ts";
import type { ModelEntry, ModelSettings } from "./settings.ts";
import type { ProviderStatus } from "../protocol/bridge.ts";

export interface SharedDiscoverModel {
    readonly model: string;
    readonly provider: string;
}

export function discoverModels(settings: ModelSettings | undefined, providers: readonly ProviderStatus[]): readonly ModelEntry[] {
    if (settings === undefined) return [];
    const connected = new Set(providers.filter((provider) => provider.connected && provider.enabled).map((provider) => provider.id));
    return allModels(settings).filter((entry) => entry.available && connected.has(entry.provider));
}

// The page knows the ids in its current post; the list it gets holds only those models' providers.
export function sharedDiscoverModels(
    settings: ModelSettings | undefined,
    providers: readonly ProviderStatus[],
    postModels: readonly string[],
): readonly SharedDiscoverModel[] {
    const inPost = new Set(postModels);
    return discoverModels(settings, providers)
        .filter((entry) => inPost.has(entry.model))
        .map((entry) => ({ model: entry.model, provider: entry.provider }));
}

export interface SharedModelGroup {
    readonly model: string;
    readonly providers: readonly string[];
}

// One group per model, with its providers in the order Settings lists them.
export function groupSharedModels(list: readonly SharedDiscoverModel[], providerOrder: readonly string[] = []): readonly SharedModelGroup[] {
    const rank = (provider: string): number => {
        const index = providerOrder.indexOf(provider);
        return index === -1 ? Number.MAX_SAFE_INTEGER : index;
    };
    const groups = new Map<string, string[]>();
    for (const item of list) {
        const providers = groups.get(item.model) ?? [];
        if (!providers.includes(item.provider)) providers.push(item.provider);
        groups.set(item.model, providers);
    }
    return [...groups].map(([model, providers]) => ({
        model,
        providers: [...providers].sort((left, right) => rank(left) - rank(right) || left.localeCompare(right)),
    }));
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

// How many distinct models in the post run on a connected provider, and how many the post names.
export function discoverPostCounts(
    postModels: readonly string[] | undefined,
    available: readonly ModelEntry[],
): { readonly mine: number; readonly total: number } {
    if (postModels === undefined) return { mine: 0, total: 0 };
    const unique = [...new Set(postModels)];
    const mine = new Set(available.map((entry) => entry.model));
    return { mine: unique.filter((model) => mine.has(model)).length, total: unique.length };
}
