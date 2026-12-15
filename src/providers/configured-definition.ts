import { statSync } from "node:fs";

import {
    checkVeraConfigValue,
    defaultVeraConfigPath,
    migrateShippedProviderDeclarations,
} from "../config.ts";
import { readRegularFileTextSync } from "../store/regular-file.ts";
import {
    providerDefinition,
    resolveProviders,
    shippedModelSources,
    type ProviderDefinition,
} from "./definitions.ts";

interface ConfiguredCache {
    readonly path: string;
    readonly mtimeMs: number;
    readonly size: number;
    readonly definitions: ReadonlyMap<string, ProviderDefinition>;
}

const NO_CONFIGURED: ReadonlyMap<string, ProviderDefinition> = new Map();

let configuredCache: ConfiguredCache | undefined;

/** The shipped definition for an id, else the definition of a provider declared in this profile's config.json. */
export function knownProviderDefinition(id: string): ProviderDefinition | undefined {
    return providerDefinition(id) ?? configuredDefinitions().get(id);
}

/** The models.dev namespaces the stored price data keeps: the shipped ones plus those of configured providers. */
export function storedModelSources(): readonly string[] {
    const sources = new Set<string>(shippedModelSources());
    for (const definition of configuredDefinitions().values()) {
        if (definition.model_source !== undefined) sources.add(definition.model_source);
    }
    return [...sources].sort();
}

function configuredDefinitions(): ReadonlyMap<string, ProviderDefinition> {
    const path = defaultVeraConfigPath();
    let stats;
    try {
        stats = statSync(path);
    } catch {
        configuredCache = undefined;
        return NO_CONFIGURED;
    }
    const cached = configuredCache;
    if (cached !== undefined
        && cached.path === path
        && cached.mtimeMs === stats.mtimeMs
        && cached.size === stats.size) {
        return cached.definitions;
    }
    const definitions = readConfiguredDefinitions(path);
    configuredCache = { path, mtimeMs: stats.mtimeMs, size: stats.size, definitions };
    return definitions;
}

// Parses in memory only: a legacy declaration is migrated in the result, never written back to the file.
function readConfiguredDefinitions(path: string): ReadonlyMap<string, ProviderDefinition> {
    try {
        const value: unknown = JSON.parse(readRegularFileTextSync(path));
        const migrated = migrateShippedProviderDeclarations(path, value, { persist: false });
        const config = checkVeraConfigValue(path, migrated);
        if (config.providers === undefined) return NO_CONFIGURED;
        const resolved = resolveProviders({
            providers: config.providers,
            provider_endpoints: config.provider_endpoints,
        });
        return new Map(
            resolved
                .filter((provider) => provider.source === "profile")
                .map((provider) => [provider.id, provider.definition]),
        );
    } catch {
        return NO_CONFIGURED;
    }
}
