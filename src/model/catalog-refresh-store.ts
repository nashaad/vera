import { createHash, randomUUID } from "node:crypto";
import { mkdirSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { isSafeProviderId } from "../providers/provider-id.ts";
import { createFileReadCache } from "../store/read-cache.ts";
import { readRegularFileTextSync } from "../store/regular-file.ts";
import { providerCatalogCacheDir, type ProviderCatalogCacheOptions } from "./catalog-cache.ts";

export interface CatalogRefreshAttempt {
    readonly at: string;
    readonly outcome: "success" | "failure";
    readonly hasSavedList: boolean;
}

export interface CatalogRefreshRecord extends CatalogRefreshAttempt {
    readonly scope: string;
    readonly lastSuccessAt?: string;
}

export function catalogRefreshScope(
    provider: { readonly baseUrl?: string; readonly protocol?: string },
    endpointIdentity?: string,
): string {
    return createHash("sha256").update(JSON.stringify([endpointIdentity ?? provider.baseUrl ?? null, provider.protocol ?? null])).digest("hex");
}

function recordPath(provider: string, options: ProviderCatalogCacheOptions): string {
    if (!isSafeProviderId(provider)) throw new Error(`Unsafe provider catalog id ${JSON.stringify(provider)}`);
    return join(options.cacheDir ?? providerCatalogCacheDir(), "catalog-refresh", `${provider}.json`);
}

function validTime(value: unknown): value is string {
    return typeof value === "string" && value.length <= 64 && Number.isFinite(Date.parse(value));
}

function validRecord(value: unknown): value is CatalogRefreshRecord {
    if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
    const row = value as Record<string, unknown>;
    return typeof row.scope === "string" && /^[a-f0-9]{64}$/.test(row.scope)
        && validTime(row.at) && (row.outcome === "success" || row.outcome === "failure")
        && typeof row.hasSavedList === "boolean"
        && (row.lastSuccessAt === undefined || validTime(row.lastSuccessAt))
        && (row.outcome !== "success" || row.lastSuccessAt === row.at)
        && Object.keys(row).every((key) => ["scope", "at", "outcome", "hasSavedList", "lastSuccessAt"].includes(key));
}

const readRecord = createFileReadCache((path): CatalogRefreshRecord | undefined => {
    try {
        const value: unknown = JSON.parse(readRegularFileTextSync(path, 1024));
        return validRecord(value) ? value : undefined;
    } catch {
        return undefined;
    }
});

export function readCatalogRefreshRecord(provider: string, options: ProviderCatalogCacheOptions = {}): CatalogRefreshRecord | undefined {
    try { return readRecord(recordPath(provider, options)); } catch { return undefined; }
}

export function writeCatalogRefreshRecord(provider: string, scope: string, attempt: CatalogRefreshAttempt, options: ProviderCatalogCacheOptions = {}): void {
    const path = recordPath(provider, options);
    const previous = readRecord(path);
    const lastSuccessAt = attempt.outcome === "success" ? attempt.at : previous?.scope === scope ? previous.lastSuccessAt : undefined;
    const record: CatalogRefreshRecord = { scope, at: attempt.at, outcome: attempt.outcome, hasSavedList: attempt.hasSavedList,
        ...(lastSuccessAt === undefined ? {} : { lastSuccessAt }) };
    if (!validRecord(record)) throw new Error("Invalid catalog refresh record");
    const directory = join(options.cacheDir ?? providerCatalogCacheDir(), "catalog-refresh");
    mkdirSync(directory, { recursive: true, mode: 0o700 });
    const temporary = join(directory, `.${provider}-${randomUUID()}.tmp`);
    try {
        writeFileSync(temporary, `${JSON.stringify(record)}\n`, { mode: 0o600, flag: "wx" });
        renameSync(temporary, path);
    } finally {
        try { unlinkSync(temporary); } catch { /* Already renamed or not created. */ }
    }
}

export function forgetCatalogRefreshRecord(provider: string, options: ProviderCatalogCacheOptions = {}): void {
    try { unlinkSync(recordPath(provider, options)); } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
}
