export interface CatalogRefreshAttempt {
    readonly at: string;
    readonly outcome: "success" | "failure";
    readonly hasSavedList: boolean;
}

export interface CatalogFreshness {
    readonly id: string;
    readonly label: string;
    readonly refreshedAt?: string;
    readonly lastAttempt?: CatalogRefreshAttempt;
}

const STALE_AFTER_MS = 48 * 60 * 60 * 1_000;

function ageText(milliseconds: number): string {
    const minutes = Math.floor(milliseconds / 60_000);
    if (minutes < 1) return "less than a minute";
    if (minutes < 60) return `${minutes} ${minutes === 1 ? "minute" : "minutes"}`;
    const hours = Math.floor(minutes / 60);
    if (hours < 24) return `${hours} ${hours === 1 ? "hour" : "hours"}`;
    const days = Math.floor(hours / 24);
    return `${days} ${days === 1 ? "day" : "days"}`;
}

function noticeForCatalog(catalog: CatalogFreshness, now: number): string | undefined {
    const refreshedAt = catalog.refreshedAt === undefined
        ? NaN
        : Date.parse(catalog.refreshedAt);
    const age = Number.isFinite(refreshedAt) && refreshedAt <= now
        ? now - refreshedAt
        : undefined;
    if (catalog.lastAttempt?.outcome === "failure") {
        if (!catalog.lastAttempt.hasSavedList) {
            return `${catalog.label} refresh failed, no saved list`;
        }
        return age === undefined
            ? `${catalog.label} refresh failed, showing the saved list`
            : `${catalog.label} refresh failed, showing the list from ${ageText(age)} ago`;
    }
    return age !== undefined && age > STALE_AFTER_MS
        ? `${catalog.label} models last refreshed ${ageText(age)} ago`
        : undefined;
}

export function catalogRefreshNotice(
    catalogs: readonly CatalogFreshness[] | undefined,
    refreshableProviders: readonly string[] | undefined,
    now: number = Date.now(),
): string | undefined {
    const refreshable = new Set(refreshableProviders ?? []);
    let first: string | undefined;
    let count = 0;
    for (const catalog of catalogs ?? []) {
        if (!refreshable.has(catalog.id)) continue;
        const notice = noticeForCatalog(catalog, now);
        if (notice === undefined) continue;
        first ??= notice;
        count += 1;
    }
    return count > 1 ? `${count} catalogs need a refresh` : first;
}
