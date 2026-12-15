import { createReadCache } from "../store/read-cache.ts";

import { effectiveCatalog, type EffectiveCatalogOptions } from "./catalog.ts";
import { mergeModelDetails, storedReasoningLevels } from "./catalog-details.ts";
import type {
    CatalogModel,
    ModelPricing,
    ReasoningLevel,
    ReasoningLevelId,
} from "./catalog-shape.ts";
import { curatedKey } from "./curated-models.ts";
import {
    loadPoolFile,
    type LoadPoolFileOptions,
} from "./pool-file-loader.ts";
import {
    IMAGES_LEARNED_KEY,
    effortLearnedKey,
    isCuratedPoolEntry,
    isVerifiedPoolEntry,
    type PoolFileModel,
    providerOf,
} from "./pool-file.ts";
import { resolveImageSupportFromSources } from "./image-support.ts";
import { modelNameFromId } from "./model-names.ts";
import { readModelDetails } from "./price-list.ts";
import { poolNameOf } from "./pool-names.ts";
import { isSelectable, supportedEfforts } from "./pool-policy.ts";
import type { SuggestedModel } from "./suggested-model.ts";
import type { ReductionReason } from "./catalog-reduction.ts";

export interface AvailableModel {
    readonly provider: string;
    readonly model: string;
    readonly label: string;
    /** The same model under whatever spelling its route uses, so a client can tell two routes for one model apart. */
    readonly identity?: string;
    readonly description: string;
    readonly contextWindow?: number;
    readonly pricing?: ModelPricing;
    readonly imageSupport?: boolean;
    readonly refreshable?: boolean;
    readonly verified?: boolean;
    readonly verificationError?: string;
    readonly hiddenByDefault?: ReductionReason;
    readonly levels: readonly ReasoningLevel[];
    readonly defaultLevel?: ReasoningLevelId;
    readonly recommended?: boolean;
    readonly recommendedOrder?: number;
    readonly role?: string;
}

export interface PooledModel {
    readonly provider: string;
    readonly model: string;
    readonly label: string;
    readonly poolName?: string;
    readonly displayName?: string;
    readonly available: boolean;
    readonly verified: boolean;
    readonly description?: string;
    readonly contextWindow?: number;
    readonly pricing?: ModelPricing;
    readonly imageSupport?: boolean;
    readonly levels: readonly ReasoningLevel[];
    readonly defaultLevel?: ReasoningLevelId;
    readonly recommended?: boolean;
    readonly recommendedOrder?: number;
    readonly role?: string;
}

function recommendation(
    model: CatalogModel | undefined,
): Pick<AvailableModel, "recommended" | "recommendedOrder" | "role"> {
    if (model?.recommended !== true) return {};
    return {
        recommended: true,
        ...(model.recommendedOrder === undefined ? {} : { recommendedOrder: model.recommendedOrder }),
        ...(model.role === undefined ? {} : { role: model.role }),
    };
}

export interface CatalogViewOptions
    extends LoadPoolFileOptions, EffectiveCatalogOptions {
    readonly includeUncurated?: boolean;
}

const availableCache = createReadCache<readonly AvailableModel[]>();
const pooledCache = createReadCache<readonly PooledModel[]>();

function viewKey(options: CatalogViewOptions): string {
    return JSON.stringify([options.userPath, options.repoPath, options.repoRoot,
        options.cacheDir, options.includeUncurated,
        options.modelPricesPath, options.shippedModelDetailsPath]);
}

function viewInputs(models: readonly SuggestedModel[], options: CatalogViewOptions): readonly unknown[] {
    return [JSON.stringify(models), loadPoolFile(options).merged,
        ...[...new Set(models.map((model) => model.provider))]
            .map((provider) => effectiveCatalog(provider, options))];
}

/** Adds each model's levels to the host's runnable list. Label and description stay as the host supplied them: discovery knows names for models the shipped catalog has never. */
export function availableModelsWithLevels(
    models: readonly SuggestedModel[],
    options: CatalogViewOptions = {},
): readonly AvailableModel[] {
    return availableCache(viewKey(options), viewInputs(models, options),
        () => buildAvailableModelsWithLevels(models, options));
}

function buildAvailableModelsWithLevels(
    models: readonly SuggestedModel[],
    options: CatalogViewOptions,
): readonly AvailableModel[] {
    const lookup = catalogLookup(options);
    const file = loadPoolFile(options).merged;
    const available: AvailableModel[] = models.map((model) => {
        const catalogModel = lookup(model.provider, model.model);
        const entry = file.models[`${model.provider}/${model.model}`];
        const stored = catalogModel === undefined
            ? readModelDetails(model.provider, model.model, options.modelPricesPath, options.shippedModelDetailsPath)
            : undefined;
        const storedLevels = stored === undefined
            ? []
            : storedReasoningLevels(model.provider, stored.reasoning_options);
        const levels = admittedLevels(catalogModel?.levels ?? storedLevels, entry);
        const contextWindow = model.contextWindow
            ?? catalogModel?.context_window
            ?? stored?.limits?.context;
        const label = entry?.displayName ?? (
            model.label === modelNameFromId(model.model) || model.label === model.model
                ? catalogModel?.label ?? stored?.name ?? model.label
                : model.label
        );
        return {
            provider: model.provider,
            model: model.model,
            identity: curatedKey(model.model),
            label,
            ...(entry?.learned?.probe === undefined ? {} : { verified: isVerifiedPoolEntry(entry) }),
            ...(entry?.learned?.probe?.error === undefined ? {} : { verificationError: entry.learned.probe.error }),
            description: (model.description ?? "") === "" ? catalogModel?.description ?? "" : model.description ?? "",
            ...(contextWindow === undefined
                ? {}
                : { contextWindow }),
            ...(catalogModel?.pricing === undefined
                ? {}
                : { pricing: catalogModel.pricing }),
            ...(catalogModel?.image_support === undefined
                ? {}
                : { imageSupport: catalogModel.image_support }),
            ...(model.refreshable === true ? { refreshable: true } : {}),
            ...(model.hiddenByDefault === undefined
                ? {}
                : { hiddenByDefault: model.hiddenByDefault }),
            levels,
            ...(catalogModel?.default_level === undefined
                    || !levels.some(
                        (level) => level.id === catalogModel.default_level,
                    )
                ? {}
                : { defaultLevel: catalogModel.default_level }),
            ...recommendation(catalogModel),
        };
    });
    return orderAvailableRecommendations(available, options);
}

function orderAvailableRecommendations(
    models: AvailableModel[],
    options: EffectiveCatalogOptions,
): AvailableModel[] {
    const groups = new Map<string, { slots: number[]; models: AvailableModel[] }>();
    models.forEach((model, index) => {
        if (model.recommended !== true) return;
        const group = groups.get(model.provider) ?? { slots: [], models: [] };
        group.slots.push(index);
        group.models.push(model);
        groups.set(model.provider, group);
    });
    for (const [provider, group] of groups) {
        if (group.models.length < 2) continue;
        const ranks = new Map<string, number>();
        effectiveCatalog(provider, options).models.forEach((model, index) => {
            if (model.recommended === true) ranks.set(model.id, index);
        });
        group.models.sort((left, right) => ranks.get(left.model)! - ranks.get(right.model)!);
        group.slots.forEach((slot, index) => {
            models[slot] = group.models[index]!;
        });
    }
    return models;
}

export function pooledModels(
    available: readonly SuggestedModel[],
    options: CatalogViewOptions = {},
): readonly PooledModel[] {
    return pooledCache(viewKey(options), viewInputs(available, options),
        () => buildPooledModels(available, options));
}

function buildPooledModels(
    available: readonly SuggestedModel[],
    options: CatalogViewOptions,
): readonly PooledModel[] {
    const lookup = catalogLookup(options);
    const knownModels = new Map<string, CatalogModel>();
    for (const model of available) {
        knownModels.set(
            `${model.provider}/${model.model}`,
            lookup(model.provider, model.model)
                ?? mergeModelDetails(
                    model.provider,
                    suggestedAsCatalogModel(model),
                    readModelDetails(model.provider, model.model, options.modelPricesPath, options.shippedModelDetailsPath),
                ),
        );
    }

    const file = loadPoolFile(options).merged;

    return Object.entries(file.models).flatMap(([id, entry]): PooledModel[] => {
        const provider = providerOf(id);
        if (
            provider === undefined || !isSelectable(id, file)
            || (!options.includeUncurated && !isCuratedPoolEntry(entry))
        ) {
            return [];
        }
        const name = id.slice(provider.length + 1);
        const poolName = poolNameOf(file, id);
        const named = { ...(poolName === undefined ? {} : { poolName }),
            ...(entry.displayName === undefined ? {} : { displayName: entry.displayName }) };
        const verified = isVerifiedPoolEntry(entry);
        const model = knownModels.get(id);
        if (model === undefined) {
            // The name a catalog gave it outlives the catalog: the saved list still knows the label.
            const known = lookup(provider, name);
            const storedKnown = known === undefined
                ? readModelDetails(provider, name, options.modelPricesPath, options.shippedModelDetailsPath)
                : undefined;
            return [{
                provider,
                model: name,
                label: entry.displayName ?? known?.label ?? storedKnown?.name ?? modelNameFromId(name),
                ...named,
                available: false,
                verified,
                levels: [],
            }];
        }
        const levels = resolvedLevels(model, entry);
        const learned = entry?.learned?.[IMAGES_LEARNED_KEY];
        const imageSupport = resolveImageSupportFromSources({
            ...(typeof entry?.images === "boolean"
                ? { declared: entry.images }
                : {}),
            ...(learned === undefined ? {} : { learned }),
            ...(model.image_support === undefined
                ? {}
                : { catalog: model.image_support }),
        });
        return [{
            provider,
            model: name,
            label: entry.displayName ?? model.label,
            ...named,
            available: true,
            verified,
            ...(model.description === undefined
                ? {}
                : { description: model.description }),
            ...(model.context_window === undefined
                ? {}
                : { contextWindow: model.context_window }),
            ...(model.pricing === undefined ? {} : { pricing: model.pricing }),
            ...(imageSupport === undefined ? {} : { imageSupport }),
            levels,
            ...(model.default_level === undefined
                    || !levels.some((level) => level.id === model.default_level)
                ? {}
                : { defaultLevel: model.default_level }),
            ...recommendation(model),
        }];
    });
}

/** Ordered strongest first. Callers reverse; none may re-derive order from names. */
function resolvedLevels(
    model: CatalogModel,
    entry: PoolFileModel,
): readonly ReasoningLevel[] {
    const seen = new Set<string>();
    return supportedEfforts({ entry, catalogModel: model }).flatMap(
        (resolution) => {
            const wire = resolution.wire;
            if (wire === undefined || seen.has(wire)) {
                return [];
            }
            seen.add(wire);
            const fromCatalog = model.levels.find(
                (level) => level.id === resolution.level,
            ) ?? model.levels.find(
                (level) => (level.wire ?? level.id) === wire,
            );
            return [
                fromCatalog ?? {
                    id: resolution.level,
                    label: resolution.level,
                    ...(wire === resolution.level ? {} : { wire }),
                },
            ];
        },
    ).reverse();
}

function isAdmitted(level: string, entry: PoolFileModel | undefined): boolean {
    if (entry === undefined) {
        return true;
    }
    if (entry.efforts !== undefined && level in entry.efforts) {
        return entry.efforts[level] !== null;
    }
    return entry.learned?.[effortLearnedKey(level)]?.ok !== false;
}

function admittedLevels(
    levels: readonly ReasoningLevel[],
    entry: PoolFileModel | undefined,
): readonly ReasoningLevel[] {
    return levels.filter((level) => isAdmitted(level.id, entry));
}

export function knownReasoningEfforts(
    provider: string,
    model: string,
    pooled: readonly PooledModel[] = [],
    options: CatalogViewOptions = {},
): readonly string[] {
    const poolEntry = pooled.find((entry) =>
        entry.provider === provider && entry.model === model && entry.available);
    if (poolEntry !== undefined) return poolEntry.levels.map((level) => level.id);
    const catalogModel = effectiveCatalog(provider, options).models
        .find((entry) => entry.id === model);
    const stored = catalogModel === undefined
        ? readModelDetails(provider, model, options.modelPricesPath, options.shippedModelDetailsPath)
        : undefined;
    const levels = catalogModel?.levels.map((level) => level.id)
        ?? storedReasoningLevels(provider, stored?.reasoning_options).map((level) => level.id);
    return admittedEffortIds(provider, model, levels, options);
}

export function admittedEffortIds<T extends string>(
    provider: string,
    model: string,
    levels: readonly T[],
    options: CatalogViewOptions = {},
): readonly T[] {
    const entry = loadPoolFile(options).merged.models[`${provider}/${model}`];
    if (entry === undefined) {
        return levels;
    }
    return levels.filter((level) => isAdmitted(level, entry));
}

function catalogLookup(
    options: EffectiveCatalogOptions,
): (provider: string, model: string) => CatalogModel | undefined {
    const catalogs = new Map<string, readonly CatalogModel[]>();
    return (provider, model) => {
        let models = catalogs.get(provider);
        if (models === undefined) {
            models = effectiveCatalog(provider, options).models;
            catalogs.set(provider, models);
        }
        return models.find((candidate) => candidate.id === model);
    };
}

function suggestedAsCatalogModel(model: SuggestedModel): CatalogModel {
    return {
        id: model.model,
        label: model.label,
        description: model.description,
        ...(model.contextWindow === undefined
            ? {}
            : { context_window: model.contextWindow }),
        levels: [],
    };
}

/** Which level list applies to one model, given only the two projections a client holds. */
export function levelsForModel(
    provider: string | undefined,
    model: string,
    pooled: readonly PooledModel[] = [],
    available: readonly AvailableModel[] = [],
): {
    readonly levels: readonly ReasoningLevel[];
    readonly defaultLevel?: ReasoningLevelId;
} {
    const matches = (candidate: { provider: string; model: string }) =>
        candidate.model === model
        && (provider === undefined || candidate.provider === provider);
    const entry = pooled.find((candidate) =>
        matches(candidate) && candidate.available
    ) ?? available.find(matches);
    return {
        levels: entry?.levels ?? [],
        ...(entry?.defaultLevel === undefined
            ? {}
            : { defaultLevel: entry.defaultLevel }),
    };
}
