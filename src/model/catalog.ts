import {
    createFileReadCache,
    createReadCache,
    fileReadStamp,
} from "../store/read-cache.ts";
import {
    isFromAnotherBuild,
    providerCatalogCacheDir,
    providerCatalogCachePath,
} from "./catalog-cache.ts";
import type {
    CatalogModel,
    ModelPricing,
    ProviderCatalog,
    ReasoningLevel,
} from "./catalog-shape.ts";
import {
    curatedKey,
    curatedKeys,
    curatedModels,
    curatedSelection,
    type CuratedModel,
} from "./curated-models.ts";
import {
    joinSettingsOverlay,
    overlayCatalogLevels,
    type SettingsOverlay,
} from "./settings-overlay.ts";
import { mergeModelDetails } from "./catalog-details.ts";
import { readModelDetails, SHIPPED_MODEL_DETAILS_PATH, modelPricesCachePath } from "./price-list.ts";
import { readRegularFileTextSync } from "../store/regular-file.ts";

interface SourceModel {
    readonly id: string;
    readonly label?: string;
    readonly description?: string;
    readonly order?: number;
    readonly context_window?: number;
    readonly created?: number;
    readonly tool_support?: boolean;
    readonly image_support?: boolean;
    readonly thinking_support?: boolean;
    readonly pricing?: ModelPricing;
    readonly default_level?: string;
    readonly levels_known?: boolean;
    readonly levels?: readonly ReasoningLevel[];
}

interface SourceCatalog {
    readonly schema_version: 2;
    readonly provider: string;
    readonly fetched_at?: string;
    readonly models: readonly SourceModel[];
}

export interface EffectiveCatalogOptions {
    readonly cacheDir?: string;
    /** The curated picks, which name a model without naming a provider. */
    readonly curated?: readonly CuratedModel[];
    /** Test seam. Absent reads the shipped overlay file. */
    readonly overlay?: SettingsOverlay;
    /** A listing held in memory instead of on disk, such as a setup draft before it is saved. */
    readonly snapshot?: ProviderCatalog;
    /** Test seam for the stored models.dev cache. */
    readonly modelPricesPath?: string;
    /** Test seam for the shipped models.dev details. */
    readonly shippedModelDetailsPath?: string;
    /** Read only shipped details, never a profile listing or fetched cache. */
    readonly bundledOnly?: boolean;
}

export function loadDiscoveryCatalog(
    provider: string,
    cacheDir = providerCatalogCacheDir(),
): ProviderCatalog | undefined {
    const catalog = loadDiscoverySource(provider, cacheDir);
    return catalog === undefined ? undefined : toProviderCatalog(catalog);
}

const catalogCache = createReadCache<ProviderCatalog>();

export function effectiveCatalog(
    provider: string,
    options: EffectiveCatalogOptions = {},
): ProviderCatalog {
    const inMemory = options.snapshot?.provider === provider;
    const discovery: SourceCatalog | undefined = inMemory
        ? options.snapshot
        : options.bundledOnly === true
            ? undefined
            : loadDiscoverySource(provider, options.cacheDir);
    const picks = options.curated ?? curatedModels();
    const modelPricesPath = options.bundledOnly === true
        ? null
        : options.modelPricesPath ?? modelPricesCachePath();
    const shippedModelDetailsPath = options.shippedModelDetailsPath ?? SHIPPED_MODEL_DETAILS_PATH;
    const key = JSON.stringify([provider, options.cacheDir ?? providerCatalogCacheDir(), inMemory ? "draft" : "disk"]);
    return catalogCache(key, [
        discovery,
        picks,
        options.overlay,
        modelPricesPath === null ? undefined : fileReadStamp(modelPricesPath),
        fileReadStamp(shippedModelDetailsPath),
    ], () => {
        const listed = (discovery?.models ?? [])
            .map(toCatalogModel)
            .filter((model): model is CatalogModel => model !== undefined)
            .map((model) => mergeModelDetails(
                provider,
                model,
                readModelDetails(provider, model.id, modelPricesPath, shippedModelDetailsPath),
            ))
            .map((model) => withSettingsOverlay(provider, model, options.overlay));
        return {
            schema_version: 2,
            provider,
            models: curateModels(listed, picks),
        };
    });
}

/**
 * The curated overlay on a listing: which rows are picks, with their order, role
 * and note. The listing keeps its own header and its own row order, so a draft
 * still carries the endpoint and fetch time it was discovered with and a
 * bundled catalog keeps the order it ships in.
 */
export function withCuratedOverlay(
    catalog: ProviderCatalog,
    options: Pick<EffectiveCatalogOptions, "curated"> = {},
): ProviderCatalog {
    return { ...catalog, models: markedCurated(catalog.models, options.curated ?? curatedModels()) };
}

function curateModels(
    listed: readonly CatalogModel[],
    picks: readonly CuratedModel[],
): readonly CatalogModel[] {
    return orderCuratedModels([...markedCurated(listed, picks)].sort(compareModels));
}

// The pick flags a listing carries: recommended, its rank in the picks, role and note.
function markedCurated(
    listed: readonly CatalogModel[],
    picks: readonly CuratedModel[],
): readonly CatalogModel[] {
    const curated = curatedSelection(
        listed.map((model) => ({ id: model.id, label: model.label })),
        curatedKeys(picks),
    );
    const details = new Map<string, { readonly order: number; readonly role?: string; readonly note?: string }>();
    picks.forEach((pick, order) => {
        const key = curatedKey(pick.model);
        if (!details.has(key)) details.set(key, {
            order,
            ...(pick.role === undefined ? {} : { role: pick.role }),
            ...(pick.note === undefined ? {} : { note: pick.note }),
        });
    });
    return listed.map((model) => withCuration(model, curated, details));
}

function withSettingsOverlay(
    provider: string,
    model: CatalogModel,
    overlay?: SettingsOverlay,
): CatalogModel {
    const liveThinking = model.thinking_support === true || model.levels.length > 0;
    const row = joinSettingsOverlay({
        provider,
        listingId: model.id,
        liveThinking,
        ...(overlay === undefined ? {} : { overlay }),
    });
    if (row === undefined) return model;
    return {
        ...model,
        levels: overlayCatalogLevels(row),
    };
}

function withCuration(
    model: CatalogModel,
    curated: ReadonlyMap<string, string>,
    details: ReadonlyMap<string, { readonly order: number; readonly role?: string; readonly note?: string }>,
): CatalogModel {
    const pickKey = curated.get(model.id);
    if (pickKey === undefined) return model;
    const pick = details.get(pickKey);
    return {
        ...model,
        recommended: true,
        ...(pick === undefined ? {} : { recommendedOrder: pick.order }),
        ...(pick?.role === undefined ? {} : { role: pick.role }),
        ...((model.description ?? "") === "" && pick?.note !== undefined ? { description: pick.note } : {}),
    };
}

function orderCuratedModels(models: CatalogModel[]): CatalogModel[] {
    let start = 0;
    while (start < models.length) {
        let end = start + 1;
        while (end < models.length && models[end]!.order === models[start]!.order) end++;
        const recommended: CatalogModel[] = [];
        for (let index = start; index < end; index++) {
            const model = models[index]!;
            if (model.recommended === true) recommended.push(model);
        }
        recommended.sort((left, right) =>
            (left.recommendedOrder ?? 0) - (right.recommendedOrder ?? 0)
        );
        // Only the recommended slots move; other rows keep their positions.
        let next = 0;
        for (let index = start; index < end; index++) {
            if (models[index]!.recommended === true) models[index] = recommended[next++]!;
        }
        start = end;
    }
    return models;
}

function loadDiscoverySource(
    provider: string,
    cacheDir = providerCatalogCacheDir(),
): SourceCatalog | undefined {
    try {
        const catalog = readDiscoverySource(providerCatalogCachePath(provider, cacheDir));
        return catalog?.provider === provider ? catalog : undefined;
    } catch {
        return undefined;
    }
}

const readDiscoverySource = createFileReadCache((path): SourceCatalog | undefined => {
    try {
        const value: unknown = JSON.parse(readRegularFileTextSync(path));
        return isFromAnotherBuild(value) ? undefined : parseCatalog(value);
    } catch {
        return undefined;
    }
});

function parseCatalog(value: unknown): SourceCatalog | undefined {
    const catalog = asRecord(value);
    if (catalog === undefined
        || catalog.schema_version !== 2
        || typeof catalog.provider !== "string"
        || !Array.isArray(catalog.models)
        || (catalog.fetched_at !== undefined
            && typeof catalog.fetched_at !== "string")) {
        return undefined;
    }

    return {
        schema_version: 2,
        provider: catalog.provider,
        ...(catalog.fetched_at === undefined
            ? {}
            : { fetched_at: catalog.fetched_at as string }),
        models: catalog.models
            .map(parseModel)
            .filter((model): model is SourceModel => model !== undefined),
    };
}

function parseModel(value: unknown): SourceModel | undefined {
    const model = asRecord(value);
    if (model === undefined
        || typeof model.id !== "string"
        || model.id.length === 0
        || !optionalType(model.label, "string")
        || !optionalType(model.description, "string")
        || !optionalType(model.order, "number")
        || !optionalType(model.context_window, "number")
        || !optionalType(model.created, "number")
        || !optionalType(model.tool_support, "boolean")
        || !optionalType(model.image_support, "boolean")
        || !optionalType(model.thinking_support, "boolean")
        || !optionalType(model.default_level, "string")
        || !optionalType(model.levels_known, "boolean")
        || (model.levels !== undefined
            && (!Array.isArray(model.levels)
                || !model.levels.every(isReasoningLevel)))) {
        return undefined;
    }

    const { pricing: rawPricing, ...rest } = model;
    const pricing = optionalPricing(rawPricing);
    return {
        ...rest,
        ...(pricing === undefined ? {} : { pricing }),
    } as unknown as SourceModel;
}

/** A malformed pricing object is omitted for that row. It must not drop the model, and it must not empty the catalog. */
function optionalPricing(value: unknown): ModelPricing | undefined {
    if (value === undefined) {
        return undefined;
    }
    const pricing = asRecord(value);
    if (
        pricing === undefined
        || !nonNegativeFinite(pricing.input)
        || !nonNegativeFinite(pricing.output)
    ) {
        return undefined;
    }
    return {
        input: pricing.input,
        output: pricing.output,
        ...(nonNegativeFinite(pricing.cache) ? { cache: pricing.cache } : {}),
        ...(nonNegativeFinite(pricing.cacheWrite)
            ? { cacheWrite: pricing.cacheWrite }
            : {}),
    };
}

function nonNegativeFinite(value: unknown): value is number {
    return typeof value === "number" && Number.isFinite(value) && value >= 0;
}

function isReasoningLevel(value: unknown): value is ReasoningLevel {
    const level = asRecord(value);
    return level !== undefined
        && typeof level.id === "string"
        && typeof level.label === "string"
        && optionalType(level.description, "string")
        && optionalType(level.wire, "string");
}

function toProviderCatalog(catalog: SourceCatalog): ProviderCatalog {
    const models: CatalogModel[] = [];
    for (const model of catalog.models) {
        if (model.label === undefined) {
            continue;
        }
        models.push({
            ...model,
            label: model.label,
            levels: model.levels ?? [],
        });
    }
    return {
        schema_version: 2,
        provider: catalog.provider,
        ...(catalog.fetched_at === undefined
            ? {}
            : { fetched_at: catalog.fetched_at }),
        models,
    };
}

function toCatalogModel(model: SourceModel): CatalogModel | undefined {
    if (model.label === undefined) {
        return undefined;
    }
    return {
        ...model,
        label: model.label,
        levels: model.levels ?? [],
    };
}

function compareModels(left: CatalogModel, right: CatalogModel): number {
    if (left.order !== right.order) {
        if (left.order === undefined) {
            return 1;
        }
        if (right.order === undefined) {
            return -1;
        }
        return left.order - right.order;
    }
    return left.label < right.label ? -1 : left.label > right.label ? 1 : 0;
}

function optionalType(
    value: unknown,
    type: "boolean" | "number" | "string",
): boolean {
    return value === undefined || typeof value === type;
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
    return typeof value === "object" && value !== null && !Array.isArray(value)
        ? value as Record<string, unknown>
        : undefined;
}
