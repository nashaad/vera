import { expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readSavedProviderCatalogSnapshot, writeProviderCatalogSnapshot } from "../../src/model/catalog-cache.ts";
import { catalogRefreshScope, forgetCatalogRefreshRecord, readCatalogRefreshRecord, writeCatalogRefreshRecord } from "../../src/model/catalog-refresh-store.ts";

const first = "2026-11-01T00:00:00Z";
const second = "2026-11-02T00:00:00Z";

test("refresh records replace attempts and preserve only same-scope successes", () => {
    const cacheDir = mkdtempSync(join(tmpdir(), "vera-refresh-"));
    try {
        const options = { cacheDir };
        const scope = catalogRefreshScope({ baseUrl: "https://secret@example.com", protocol: "openai" });
        const other = catalogRefreshScope({ baseUrl: "https://other.example", protocol: "openai" });
        expect(scope).not.toContain("secret");
        expect(scope).not.toBe(other);
        writeCatalogRefreshRecord("crow", scope, { at: first, outcome: "success", hasSavedList: true }, options);
        writeCatalogRefreshRecord("crow", scope, { at: second, outcome: "failure", hasSavedList: true }, { cacheDir });
        expect(readCatalogRefreshRecord("crow", { cacheDir })).toEqual({ scope, at: second, outcome: "failure", hasSavedList: true, lastSuccessAt: first });
        const path = join(cacheDir, "catalog-refresh", "crow.json");
        expect(statSync(path).mode & 0o777).toBe(0o600);
        expect(readFileSync(path, "utf8")).not.toContain("secret");
        writeCatalogRefreshRecord("crow", scope, { at: second, outcome: "success", hasSavedList: false }, options);
        expect(readCatalogRefreshRecord("crow", options)?.lastSuccessAt).toBe(second);
        expect(readCatalogRefreshRecord("crow", options)?.outcome).toBe("success");
        writeCatalogRefreshRecord("crow", other, { at: first, outcome: "failure", hasSavedList: false }, options);
        expect(readCatalogRefreshRecord("crow", options)?.lastSuccessAt).toBeUndefined();
        writeFileSync(path, "x".repeat(1025));
        expect(readCatalogRefreshRecord("crow", options)).toBeUndefined();
        writeFileSync(path, JSON.stringify({ scope, at: first, outcome: "failure", hasSavedList: "yes" }));
        expect(readCatalogRefreshRecord("crow", options)).toBeUndefined();
        forgetCatalogRefreshRecord("crow", options);
        expect(readCatalogRefreshRecord("crow", options)).toBeUndefined();
    } finally { rmSync(cacheDir, { recursive: true, force: true }); }
});

test("saved snapshot distinguishes missing, empty, and wrong provider", () => {
    const cacheDir = mkdtempSync(join(tmpdir(), "vera-refresh-snapshot-"));
    try {
        expect(readSavedProviderCatalogSnapshot("crow", { cacheDir })).toBeUndefined();
        writeProviderCatalogSnapshot({ schema_version: 2, provider: "crow", models: [] }, { cacheDir });
        expect(readSavedProviderCatalogSnapshot("crow", { cacheDir })?.models).toEqual([]);
        writeFileSync(join(cacheDir, "crow.json"), JSON.stringify({ schema_version: 2, provider: "other", models: [] }));
        expect(readSavedProviderCatalogSnapshot("crow", { cacheDir })).toBeUndefined();
    } finally { rmSync(cacheDir, { recursive: true, force: true }); }
});
