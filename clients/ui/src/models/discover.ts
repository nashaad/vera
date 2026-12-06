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

export function sharedDiscoverModels(settings: ModelSettings | undefined, providers: readonly ProviderStatus[]): readonly SharedDiscoverModel[] {
    return discoverModels(settings, providers).map((entry) => ({ model: entry.model, provider: entry.provider }));
}
