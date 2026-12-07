import { createFileReadCache, createReadCache } from "../store/read-cache.ts";
import {
    mkdirSync,
    readdirSync,
    renameSync,
    unlinkSync,
    writeFileSync,
} from "node:fs";
import { randomUUID } from "node:crypto";
import { dirname, join, resolve } from "node:path";

import type { ProviderCatalog } from "./catalog-shape.ts";
import {
    selectedVeraHome,
    veraRuntimeDirectoryIn,
} from "../profile-paths.ts";
import { isSafeProviderId } from "../providers/provider-id.ts";
import { cacheBuildId } from "../release/cache-build-id.ts";
import { readRegularFileTextSync } from "../store/regular-file.ts";

let workerCatalogReadOnly = false;

export function forbidWorkerCatalogWrites(): void {
    workerCatalogReadOnly = true;
}

export interface ProviderCatalogCacheOptions {
    readonly cacheDir?: string;
}

export function providerCatalogCacheDir(home?: string): string {
    return join(veraRuntimeDirectoryIn(selectedVeraHome(home)), "cache");
}

export function providerCatalogCachePath(
    provider: string,
    cacheDir = providerCatalogCacheDir(),
): string {
    if (!isSafeProviderId(provider)) {
        throw new Error(`Unsafe provider catalog id ${JSON.stringify(provider)}`);
    }
    const directory = resolve(cacheDir);
    const path = resolve(directory, `${provider}.json`);
    if (dirname(path) !== directory) {
        throw new Error(`Provider catalog path escaped ${directory}`);
    }
    return path;
}

export function writeProviderCatalogSnapshot(
    catalog: ProviderCatalog,
    options: ProviderCatalogCacheOptions = {},
): void {
    if (workerCatalogReadOnly) throw new Error("Worker provider catalog is read only");
    const directory = options.cacheDir ?? providerCatalogCacheDir();
    const path = providerCatalogCachePath(catalog.provider, directory);
    const temporaryPath = join(
        directory,
        `.${catalog.provider}-${randomUUID()}.tmp`,
    );

    mkdirSync(directory, { recursive: true });
    writeFileSync(
        temporaryPath,
        `${JSON.stringify({ ...catalog, build_id: cacheBuildId() }, null, 2)}\n`,
    );
    renameSync(temporaryPath, path);
}

export const DEFAULT_CATALOG_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;

export function readFreshProviderCatalogSnapshot(
    provider: string,
    maxAgeMs: number,
    options: ProviderCatalogCacheOptions = {},
    endpoint?: string,
): ProviderCatalog | undefined {
    if (!(maxAgeMs > 0)) {
        return undefined;
    }
    const snapshot = readProviderCatalogSnapshot(provider, options);
    if (snapshot.models.length === 0 || snapshot.fetched_at === undefined) {
        return undefined;
    }
    if (endpoint !== undefined && snapshot.endpoint !== endpoint) {
        return undefined;
    }
    const fetchedAt = Date.parse(snapshot.fetched_at);
    if (Number.isNaN(fetchedAt)) {
        return undefined;
    }
    const age = Date.now() - fetchedAt;
    return age >= 0 && age < maxAgeMs ? snapshot : undefined;
}

const snapshotCache = createReadCache<ProviderCatalog>();

export function readProviderCatalogSnapshot(
    provider: string,
    options: ProviderCatalogCacheOptions = {},
): ProviderCatalog {
    const path = providerCatalogCachePath(provider, options.cacheDir);

    const snapshot = readSnapshot(path);
    return snapshotCache(path, [snapshot], () => snapshot ?? emptyCatalog(provider));
}

export function readSavedProviderCatalogSnapshot(
    provider: string,
    options: ProviderCatalogCacheOptions = {},
): ProviderCatalog | undefined {
    const snapshot = readSnapshot(providerCatalogCachePath(provider, options.cacheDir));
    return snapshot?.provider === provider ? snapshot : undefined;
}

const readSnapshot = createFileReadCache((path): ProviderCatalog | undefined => {
    try {
        const value: unknown = JSON.parse(readRegularFileTextSync(path));
        if (!isProviderCatalog(value) || isFromAnotherBuild(value)) {
            return undefined;
        }
        const { build_id: _buildId, ...catalog } = value as ProviderCatalog & { build_id?: unknown };
        return catalog;
    } catch {
        return undefined;
    }
});

/**
 * True only when the file names a build id and it is not this build's. A file
 * with no build id predates stamping and is read as before.
 */
export function isFromAnotherBuild(value: unknown): boolean {
    return isRecord(value)
        && value.build_id !== undefined
        && value.build_id !== cacheBuildId();
}

export function listDiscoveredProviders(
    options: ProviderCatalogCacheOptions = {},
): readonly string[] {
    const directory = options.cacheDir ?? providerCatalogCacheDir();
    try {
        return readdirSync(directory)
            .filter((name) =>
                name.endsWith(".json")
                && !name.startsWith(".")
            )
            .map((name) => name.slice(0, -".json".length));
    } catch {
        return [];
    }
}

/** The arena snapshot older builds wrote here. A catalog refresh clears it. */
export function removeStaleArenaSnapshot(
    options: ProviderCatalogCacheOptions = {},
): void {
    const directory = options.cacheDir ?? providerCatalogCacheDir();
    try {
        unlinkSync(join(directory, "webdev-arena.json"));
    } catch {
        // Nothing there to remove.
    }
}

function isProviderCatalog(value: unknown): value is ProviderCatalog {
    if (
        !isRecord(value)
        || value.schema_version !== 2
        || typeof value.provider !== "string"
        || (value.endpoint !== undefined && typeof value.endpoint !== "string")
        || !Array.isArray(value.models)
    ) {
        return false;
    }

    return value.models.every((model) =>
        isRecord(model)
        && typeof model.id === "string"
        && typeof model.label === "string"
        && Array.isArray(model.levels)
        && model.levels.every((level) =>
            isRecord(level)
            && typeof level.id === "string"
            && typeof level.label === "string"
        )
    );
}

function emptyCatalog(provider: string): ProviderCatalog {
    return {
        schema_version: 2,
        provider,
        models: [],
    };
}

function isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === "object" && value !== null;
}
