import { effectiveCatalog, type EffectiveCatalogOptions } from "./catalog.ts";
import { storedReasoningLevels } from "./catalog-details.ts";
import { EFFORT_LADDER } from "./effort-ladder.ts";
import type { EffortPool } from "./effort-pool.ts";
import type { CatalogModel, ReasoningLevel } from "./catalog-shape.ts";
import { readModelDetails } from "./price-list.ts";
import type { ModelReasoningEffort } from "./types.ts";

export interface ModelEffortLevels {
    readonly supportedEfforts: readonly string[];
    readonly defaultLevel?: string;
    readonly providerEfforts: Readonly<Record<string, string>>;
}

export interface EffortLevelsLookup {
    (model: string, requested: string): ModelEffortLevels | undefined;
}

export interface PoolEffortLevelsOptions extends EffectiveCatalogOptions {
    readonly pool: EffortPool;
    readonly provider: string;
}

export function poolEffortLevels(
    options: PoolEffortLevelsOptions,
): EffortLevelsLookup {
    return (model, requested) => {
        const resolved = options.pool.resolveEffort(
            { provider: options.provider, model },
            requested,
        );
        const providerEfforts: Record<string, string> = {};
        const supportedEfforts: string[] = [];
        for (const level of [...EFFORT_LADDER].reverse()) {
            const wire = resolved.efforts[level];
            if (typeof wire === "string" && wire.length > 0) {
                supportedEfforts.push(level);
                providerEfforts[level] = wire;
            }
        }
        if (supportedEfforts.length === 0) {
            return undefined;
        }
        const defaultLevel = effectiveCatalog(options.provider, options)
            .models.find((candidate) => candidate.id === model)
            ?.default_level;
        return {
            supportedEfforts,
            ...(defaultLevel === undefined ? {} : { defaultLevel }),
            providerEfforts,
        };
    };
}

interface DiscoveredEfforts {
    readonly entry?: CatalogModel;
    readonly levels: readonly ReasoningLevel[] | undefined;
}

/**
 * The levels one model offers: the provider listing's own, else stored
 * models.dev details, else nothing. `undefined` means neither source said.
 */
function discoverEfforts(
    provider: string,
    model: string,
    options: EffectiveCatalogOptions,
): DiscoveredEfforts {
    const entry = effectiveCatalog(provider, options).models
        .find((candidate) => candidate.id === model);
    if (entry === undefined) {
        const details = readModelDetails(
            provider,
            model,
            options.bundledOnly === true ? null : options.modelPricesPath,
            options.shippedModelDetailsPath,
        );
        if (details === undefined) return { levels: undefined };
        return {
            levels: storedReasoningLevels(provider, details.reasoning_options),
        };
    }
    if (entry.levels_known === false && entry.levels.length === 0) {
        return { entry, levels: undefined };
    }
    return {
        entry,
        levels: entry.levels,
    };
}

export function discoveredEffortIds(
    provider: string,
    model: string,
    options: EffectiveCatalogOptions = {},
): readonly ModelReasoningEffort[] | undefined {
    return discoverEfforts(provider, model, options).levels
        ?.map((level) => level.id as ModelReasoningEffort);
}

/**
 * The same read the picker makes, in the shape a request needs: the levels to
 * offer, the model's own default and any wire strings behind them. Absent means
 * the model can be sent no effort at all.
 */
export function mergedEffortLevels(
    provider: string,
    model: string,
    options: EffectiveCatalogOptions = {},
): ModelEffortLevels | undefined {
    const { entry, levels } = discoverEfforts(provider, model, options);
    if (levels === undefined) return undefined;
    if (levels.length === 0) return undefined;
    const providerEfforts: Record<string, string> = {};
    for (const level of levels) {
        if (level.wire !== undefined) providerEfforts[level.id] = level.wire;
    }
    return {
        supportedEfforts: levels.map((level) => level.id),
        ...(entry?.default_level === undefined
            ? {}
            : { defaultLevel: entry.default_level }),
        providerEfforts,
    };
}

export interface ListedEffort {
    readonly id: string;
    /** The value a provider request carries: the listing's wire string, else the id. */
    readonly wire: string;
}

/**
 * The one lookup a request reads: the level the model lists for this effort,
 * matched by id or wire string. Absent when the model does not list it.
 */
export function listedEffort(
    provider: string,
    model: string,
    effort: string,
    options: EffectiveCatalogOptions = {},
): ListedEffort | undefined {
    const levels = mergedEffortLevels(provider, model, options);
    if (levels === undefined) return undefined;
    const id = levels.supportedEfforts.find((candidate) =>
        candidate === effort || levels.providerEfforts[candidate] === effort
    );
    if (id === undefined) return undefined;
    return { id, wire: levels.providerEfforts[id] ?? id };
}
