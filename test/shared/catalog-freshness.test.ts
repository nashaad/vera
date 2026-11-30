import { describe, expect, test } from "bun:test";
import { catalogRefreshNotice, type CatalogFreshness } from "../../clients/shared/catalog-freshness.ts";

const now = Date.parse("2026-11-29T12:00:00.000Z");
const hoursAgo = (hours: number): string => new Date(now - hours * 60 * 60 * 1_000).toISOString();
const catalog = (changes: Partial<CatalogFreshness> = {}): CatalogFreshness => ({
    id: "openrouter",
    label: "OpenRouter",
    ...changes,
});
const failed = (hasSavedList: boolean) => ({
    at: hoursAgo(0),
    outcome: "failure" as const,
    hasSavedList,
});

describe("catalog refresh notice", () => {
    test("@core only flags age strictly after 48 hours", () => {
        expect(catalogRefreshNotice([catalog({ refreshedAt: hoursAgo(48) })], ["openrouter"], now))
            .toBeUndefined();
        expect(catalogRefreshNotice([catalog({ refreshedAt: hoursAgo(49) })], ["openrouter"], now))
            .toBe("OpenRouter models last refreshed 2 days ago");
    });

    test("a failed refresh names the saved list and its age", () => {
        expect(catalogRefreshNotice([
            catalog({ refreshedAt: hoursAgo(2), lastAttempt: failed(true) }),
        ], ["openrouter"], now)).toBe("OpenRouter refresh failed, showing the list from 2 hours ago");
    });

    test("a failure without a saved list is visible", () => {
        expect(catalogRefreshNotice([catalog({ lastAttempt: failed(false) })], ["openrouter"], now))
            .toBe("OpenRouter refresh failed, no saved list");
    });

    test("unknown age is quiet unless a refresh failed", () => {
        expect(catalogRefreshNotice([catalog()], ["openrouter"], now)).toBeUndefined();
        expect(catalogRefreshNotice([catalog({ refreshedAt: "invalid" })], ["openrouter"], now))
            .toBeUndefined();
        expect(catalogRefreshNotice([catalog({ lastAttempt: failed(true) })], ["openrouter"], now))
            .toBe("OpenRouter refresh failed, showing the saved list");
    });

    test("multiple affected providers produce one count", () => {
        expect(catalogRefreshNotice([
            catalog({ refreshedAt: hoursAgo(49) }),
            catalog({ id: "ollama", label: "Ollama", lastAttempt: failed(true) }),
        ], ["openrouter", "ollama"], now)).toBe("2 catalogs need a refresh");
    });

    test("providers outside the enabled refreshable set are ignored", () => {
        expect(catalogRefreshNotice([
            catalog({ lastAttempt: failed(false) }),
            catalog({ id: "other", label: "Other", refreshedAt: hoursAgo(100) }),
        ], [], now)).toBeUndefined();
    });
});
