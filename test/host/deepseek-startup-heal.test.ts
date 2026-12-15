import { expect, test } from "bun:test";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { loadVeraConfig, startingVeraConfig } from "../../src/config.ts";
import {
    providerCatalogCacheDir,
    readProviderCatalogSnapshot,
    writeProviderCatalogSnapshot,
} from "../../src/model/catalog-cache.ts";
import { effectiveCatalog } from "../../src/model/catalog.ts";
import { createAuthStorage } from "../../src/providers/auth-storage.ts";
import { configuredProviders } from "../../src/providers/registry.ts";

const LISTED_IDS = ["deepseek-v4-pro", "deepseek-flash"];
const SHIPPED_DETAILS = join(import.meta.dir, "../../config/model-details/models.json");

interface ShippedReasoningOption {
    readonly type: string;
    readonly values?: readonly string[];
}

/** Levels the shipped models.dev data gives a model: each effort value, and "off" for a toggle. */
async function shippedLevels(model: string): Promise<string[]> {
    const data = JSON.parse(await readFile(SHIPPED_DETAILS, "utf8")) as {
        providers: Record<string, Record<string, { reasoning_options?: readonly ShippedReasoningOption[] }>>;
    };
    const options = data.providers.deepseek?.[model]?.reasoning_options ?? [];
    const levels = options.flatMap((option) => {
        if (option.type === "toggle") return ["off"];
        return option.type === "effort" ? [...(option.values ?? [])] : [];
    });
    return levels.sort();
}

async function startWithListing(listing: "ok" | "unavailable") {
    const home = await mkdtemp(join(tmpdir(), "vera-deepseek-startup-"));
    const cacheDir = providerCatalogCacheDir(home);
    const config = {
        ...startingVeraConfig(),
        provider: "deepseek",
        model: "deepseek-chat",
        disabled_providers: configuredProviders(undefined)
            .filter((provider) => provider.id !== "deepseek")
            .map((provider) => provider.id),
    };
    await Bun.write(join(home, "config.json"), JSON.stringify(config));
    const configBefore = await readFile(join(home, "config.json"), "utf8");
    createAuthStorage({ path: join(home, "machine", "auth.json") })
        .setCredential("deepseek", { type: "api_key", key: "fake-key" });
    writeProviderCatalogSnapshot({
        schema_version: 2,
        provider: "deepseek",
        fetched_at: new Date().toISOString(),
        models: [{ id: "deepseek-chat", label: "deepseek-chat", levels: [] }],
    }, { cacheDir });

    const child = Bun.spawn([process.execPath, join(import.meta.dir, "../support/deepseek-startup-heal-child.ts")], {
        env: {
            PATH: process.env.PATH ?? "",
            HOME: home,
            VERA_HOME: home,
            VERA_DEV_INSTANCE: "deepseek-startup test-build",
            VERA_TEST_MODE: "1",
            VERA_TEST_DEEPSEEK_LISTING: listing,
            USER: "vera-test",
            LOGNAME: "vera-test",
            LANG: "en_US.UTF-8",
        },
        stdout: "pipe",
        stderr: "pipe",
    });
    const [exit, stdout, stderr] = await Promise.all([
        child.exited,
        new Response(child.stdout).text(),
        new Response(child.stderr).text(),
    ]);
    return { home, cacheDir, configBefore, exit, stdout, stderr };
}

test("@core DeepSeek host startup heals a broken catalog without migrating the configured model", async () => {
    const started = await startWithListing("ok");
    try {
        expect({ exit: started.exit, stdout: started.stdout, stderr: started.stderr })
            .toEqual({ exit: 0, stdout: "", stderr: "" });

        const healed = readProviderCatalogSnapshot("deepseek", { cacheDir: started.cacheDir });
        expect(healed.models.map((model) => model.id)).toEqual(LISTED_IDS);

        const catalog = effectiveCatalog("deepseek", { cacheDir: started.cacheDir });
        for (const id of LISTED_IDS) {
            const levels = catalog.models.find((model) => model.id === id)?.levels.map((level) => level.id) ?? [];
            expect(levels.sort()).toEqual(await shippedLevels(id));
            expect(levels).toContain("off");
        }
        expect(loadVeraConfig({ path: join(started.home, "config.json") }).model).toBe("deepseek-chat");
    } finally {
        await rm(started.home, { recursive: true, force: true });
    }
}, 20_000);

test("@core DeepSeek host startup survives a failed listing and keeps the saved catalog and config", async () => {
    const started = await startWithListing("unavailable");
    try {
        expect({ exit: started.exit, stdout: started.stdout, stderr: started.stderr })
            .toEqual({ exit: 0, stdout: "", stderr: "" });

        const kept = readProviderCatalogSnapshot("deepseek", { cacheDir: started.cacheDir });
        expect(kept.models).toEqual([{ id: "deepseek-chat", label: "deepseek-chat", levels: [] }]);
        expect(await readFile(join(started.home, "config.json"), "utf8")).toBe(started.configBefore);
    } finally {
        await rm(started.home, { recursive: true, force: true });
    }
}, 20_000);
