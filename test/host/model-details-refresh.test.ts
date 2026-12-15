import { expect, test } from "bun:test";
import { mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { loadVeraConfig } from "../../src/config.ts";
import {
    readModelSettingsThroughHost,
    refreshCatalogThroughHost,
} from "../../src/host/model-settings-client.ts";
import { refreshCatalogsThroughHost } from "../../src/host/catalog-refresh-client.ts";
import { startResidentHost } from "../../src/host/runtime.ts";
import type { HostModelCatalogSettings } from "../../src/host/model-catalog-settings.ts";
import { ModelEventStream } from "../../src/model/stream.ts";
import { emptyUsage, type ModelAdapter } from "../../src/model/types.ts";
import type { AuthStorage } from "../../src/providers/auth-storage.ts";
import { socketAndLoopbackTest } from "../support/socket-probe.ts";

const adapter: ModelAdapter = {
    stream() {
        const stream = new ModelEventStream();
        stream.push({ type: "start" });
        stream.push({
            type: "done",
            message: {
                role: "assistant",
                content: [{ type: "text", text: "done" }],
                source: {
                    provider: "openrouter",
                    api: "openai-chat-completions",
                    model: "moonshotai/kimi-k3",
                },
                usage: emptyUsage(),
                stopReason: "stop",
            },
        });
        return stream;
    },
};

const authStorage = {
    getCredential: () => undefined,
    setCredential: () => {},
    deleteCredential: () => {},
} satisfies AuthStorage;

function pricesBody(
    entries: readonly { readonly id: string; readonly name?: string; readonly levels?: readonly string[]; readonly context?: number }[],
): unknown {
    return {
        openrouter: {
            models: Object.fromEntries(entries.map((entry) => [
                entry.id,
                {
                    ...(entry.name === undefined ? {} : { name: entry.name }),
                    ...(entry.levels === undefined
                        ? {}
                        : { reasoning_options: [{ type: "effort", values: entry.levels }] }),
                    ...(entry.context === undefined ? {} : { limit: { context: entry.context } }),
                    cost: { input: 1, output: 2 },
                },
            ])),
        },
    };
}

function kimi(settings: HostModelCatalogSettings | undefined, id = "moonshotai/kimi-k3") {
    return settings?.availableModels?.find((model) =>
        model.provider === "openrouter" && model.model === id
    );
}

async function waitFor<T>(
    read: () => Promise<T | undefined>,
    done: (value: T) => boolean,
    what: string,
): Promise<T> {
    const deadline = Date.now() + 8_000;
    while (Date.now() < deadline) {
        const value = await read();
        if (value !== undefined && done(value)) return value;
        await Bun.sleep(20);
    }
    throw new Error(`Timed out waiting for ${what}`);
}

async function hostLog(root: string): Promise<Array<{ readonly type: string } & Record<string, unknown>>> {
    try {
        const text = await readFile(join(root, "runtime", "logs", "host.jsonl"), "utf8");
        return text.split("\n")
            .filter((line) => line.length > 0)
            .map((line) => JSON.parse(line) as { readonly type: string } & Record<string, unknown>);
    } catch {
        return [];
    }
}

function restoreEnv(name: string, previous: string | undefined): void {
    if (previous === undefined) delete process.env[name];
    else process.env[name] = previous;
}

async function setup(prefix: string, options: {
    readonly pricesUrl?: (port: number) => string;
    readonly catalogScan?: { readonly minDelayMs?: number; readonly intervalMs?: number };
    readonly modelPricesFetch?: typeof globalThis.fetch;
} = {}) {
    const root = await realpath(await mkdtemp(join(tmpdir(), prefix)));
    process.env.VERA_HOME = root;
    const listing = [{
        id: "moonshotai/kimi-k3",
        // Takes an effort and names none, so stored details decide the levels.
        supported_parameters: ["tools", "reasoning_effort"],
    }];
    let listingHits = 0;
    const provider = Bun.serve({
        port: 0,
        fetch() {
            listingHits += 1;
            return Response.json({ data: listing });
        },
    });
    let pricesHits = 0;
    const etags: Array<string | null> = [];
    const prices: {
        status: number;
        entries: Array<{ id: string; name?: string; levels?: string[]; context?: number }>;
    } = {
        status: 200,
        entries: [{ id: "moonshotai/kimi-k3", name: "Kimi K3 Live 1214", levels: ["none", "high", "max"], context: 256_000 }],
    };
    const priceServer = Bun.serve({
        port: 0,
        fetch(request) {
            pricesHits += 1;
            etags.push(request.headers.get("if-none-match"));
            if (prices.status !== 200) {
                return new Response("nope", { status: prices.status });
            }
            return new Response(JSON.stringify(pricesBody(prices.entries)), {
                status: 200,
                headers: { etag: "\"prices-v1\"" },
            });
        },
    });
    const configPath = join(root, "config.json");
    const pricesUrl = options.pricesUrl === undefined
        ? `http://localhost:${priceServer.port}/api.json`
        : options.pricesUrl(priceServer.port ?? 0);
    await writeFile(configPath, JSON.stringify({
        schema_version: 1,
        provider: "openrouter",
        model: "moonshotai/kimi-k3",
        approval_mode: "ask",
        provider_endpoints: { openrouter: `http://localhost:${provider.port}/api/v1` },
        model_prices_url: pricesUrl,
        curated_models_url: "",
    }));
    const host = await startResidentHost({
        config: loadVeraConfig({ path: configPath }),
        home: root,
        createAdapter: () => adapter,
        authStorage,
        socketPath: join(root, "host.sock"),
        lockPath: join(root, "host.json"),
        sessionDirectory: join(root, "sessions"),
        eventLogDirectory: join(root, "logs"),
        ...(options.catalogScan === undefined ? {} : { catalogScan: options.catalogScan }),
        ...(options.modelPricesFetch === undefined ? {} : { modelPricesFetch: options.modelPricesFetch }),
    });
    const agent = await host.registry.create({
        workspace: root,
        sessionPath: join(root, "sessions", "agent.jsonl"),
    });
    return {
        root, host, agent, socketPath: join(root, "host.sock"),
        provider, priceServer, prices, listingHits: () => listingHits,
        pricesHits: () => pricesHits, etags,
        async close() {
            try { await host.close(); } finally {
                provider.stop(true);
                priceServer.stop(true);
                await rm(root, { recursive: true, force: true });
            }
        },
    };
}

socketAndLoopbackTest("manual refresh fetches models.dev once and updates connected settings", async () => {
    const previousHome = process.env.VERA_HOME;
    const previousKey = process.env.OPENROUTER_API_KEY;
    process.env.OPENROUTER_API_KEY = "test-key";
    const test = await setup("vera-details-manual-");
    process.env.VERA_HOME = test.root;
    try {
        const before = await readModelSettingsThroughHost(test.socketPath, test.root);
        expect(kimi(before)?.label).toBe("Kimi K3");

        const [first, second] = await Promise.all([
            refreshCatalogThroughHost(test.socketPath, "openrouter", test.root),
            refreshCatalogThroughHost(test.socketPath, "openrouter", test.root),
        ]);
        expect(test.pricesHits()).toBe(1);
        expect(kimi(first)?.label).toBe("Kimi K3 Live 1214");
        expect(kimi(second)?.label).toBe("Kimi K3 Live 1214");
        expect(kimi(first)?.levels.map((level) => level.id)).toEqual(["off", "high", "max"]);
        expect(kimi(first)?.contextWindow).toBe(256_000);

        test.prices.entries = [{
            id: "moonshotai/kimi-k3",
            name: "Kimi K3 Live 1315",
            levels: ["low", "high"],
            context: 300_000,
        }];
        const fresh = await refreshCatalogThroughHost(test.socketPath, "openrouter", test.root);
        expect(test.pricesHits()).toBe(2);
        expect(test.etags[1]).toBe("\"prices-v1\"");
        expect(kimi(fresh)?.label).toBe("Kimi K3 Live 1315");
        expect(kimi(fresh)?.levels.map((level) => level.id)).toEqual(["low", "high"]);

        test.prices.status = 500;
        const failedDetails = await refreshCatalogThroughHost(test.socketPath, "openrouter", test.root);
        expect(test.pricesHits()).toBe(3);
        expect(kimi(failedDetails)).toMatchObject({
            model: "moonshotai/kimi-k3",
            label: "Kimi K3 Live 1315",
        });
    } finally {
        await test.close();
        restoreEnv("VERA_HOME", previousHome);
        restoreEnv("OPENROUTER_API_KEY", previousKey);
    }
}, 20_000);

socketAndLoopbackTest("Refresh all makes one models.dev request for every provider", async () => {
    const previousHome = process.env.VERA_HOME;
    const previousKey = process.env.OPENROUTER_API_KEY;
    process.env.OPENROUTER_API_KEY = "test-key";
    const test = await setup("vera-details-all-");
    process.env.VERA_HOME = test.root;
    try {
        test.prices.entries = [{
            id: "moonshotai/kimi-k3",
            name: "Kimi K3 Refresh All 1414",
            levels: ["none", "low", "medium", "high"],
        }];
        await refreshCatalogsThroughHost(test.socketPath);
        expect(test.pricesHits()).toBe(1);
        const settings = await readModelSettingsThroughHost(test.socketPath, test.root);
        expect(kimi(settings)?.label).toBe("Kimi K3 Refresh All 1414");
        expect(kimi(settings)?.levels.map((level) => level.id))
            .toEqual(["off", "low", "medium", "high"]);
    } finally {
        await test.close();
        restoreEnv("VERA_HOME", previousHome);
        restoreEnv("OPENROUTER_API_KEY", previousKey);
    }
}, 20_000);

socketAndLoopbackTest("the daily scan refreshes models.dev without a restart", async () => {
    const previousHome = process.env.VERA_HOME;
    const previousKey = process.env.OPENROUTER_API_KEY;
    process.env.OPENROUTER_API_KEY = "test-key";
    const test = await setup("vera-details-daily-", { catalogScan: { minDelayMs: 10, intervalMs: 100 } });
    process.env.VERA_HOME = test.root;
    try {
        test.prices.entries = [{
            id: "moonshotai/kimi-k3",
            name: "Kimi K3 Daily 1414",
            levels: ["none", "medium", "high"],
        }];
        const settings = await waitFor(
            () => readModelSettingsThroughHost(test.socketPath, test.root),
            (value) => kimi(value)?.label === "Kimi K3 Daily 1414",
            "the daily models.dev refresh",
        );
        expect(test.pricesHits()).toBeGreaterThanOrEqual(1);
        expect(kimi(settings)?.levels.map((level) => level.id))
            .toEqual(["off", "medium", "high"]);
    } finally {
        await test.close();
        restoreEnv("VERA_HOME", previousHome);
        restoreEnv("OPENROUTER_API_KEY", previousKey);
    }
}, 20_000);

socketAndLoopbackTest("a failed daily models.dev refresh keeps the stored details", async () => {
    const previousHome = process.env.VERA_HOME;
    const previousKey = process.env.OPENROUTER_API_KEY;
    process.env.OPENROUTER_API_KEY = "test-key";
    const test = await setup("vera-details-daily-failure-", { catalogScan: { minDelayMs: 10, intervalMs: 100 } });
    process.env.VERA_HOME = test.root;
    try {
        test.prices.status = 500;
        await waitFor(
            () => hostLog(test.root),
            (lines) => lines.some((line) => line.type === "model_details_refresh_failed"),
            "the failed daily models.dev refresh log",
        );
        const settings = await readModelSettingsThroughHost(test.socketPath, test.root);
        expect(kimi(settings)?.label).toBe("Kimi K3");
    } finally {
        await test.close();
        restoreEnv("VERA_HOME", previousHome);
        restoreEnv("OPENROUTER_API_KEY", previousKey);
    }
}, 20_000);

socketAndLoopbackTest("an empty model_prices_url makes no request from either path", async () => {
    const previousHome = process.env.VERA_HOME;
    const previousKey = process.env.OPENROUTER_API_KEY;
    process.env.OPENROUTER_API_KEY = "test-key";
    let priceFetches = 0;
    const unusedFetch = async (): Promise<Response> => {
        priceFetches += 1;
        throw new Error("models.dev must not be fetched");
    };
    const test = await setup("vera-details-empty-url-", {
        pricesUrl: () => "",
        catalogScan: { minDelayMs: 10, intervalMs: 100 },
        modelPricesFetch: unusedFetch as unknown as typeof globalThis.fetch,
    });
    process.env.VERA_HOME = test.root;
    try {
        await waitFor(
            () => Promise.resolve(test.listingHits()),
            (hits) => hits >= 2,
            "the daily provider scan",
        );
        await refreshCatalogThroughHost(test.socketPath, "openrouter", test.root);
        expect(priceFetches).toBe(0);
        expect(test.pricesHits()).toBe(0);
    } finally {
        await test.close();
        restoreEnv("VERA_HOME", previousHome);
        restoreEnv("OPENROUTER_API_KEY", previousKey);
    }
}, 20_000);
