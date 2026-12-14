import { expect, test } from "bun:test";

import { MODELS_REFRESH_OWNER, REFRESH_RUNNING_NOTICE, beginCatalogRefresh, catalogRefreshState, clearCatalogRefresh, endCatalogRefresh, modelsRefreshedNotice, providerRefreshOwner, refreshCatalogs, refreshFailureNotice, refreshTargets, refreshedModelCount, registerCatalogReload, reloadCatalogPages, subscribeCatalogRefresh, updateCatalogRefresh } from "../../clients/ui/src/models/catalog-refresh.ts";
import type { ProviderStatus } from "../../clients/ui/src/protocol/bridge.ts";

test("catalog refresh visits every enabled refreshable provider and reloads after failures", async () => {
    const provider = (id: string, enabled: boolean): ProviderStatus => ({
        id, name: id, enabled, custom: false, connected: false, catalog_connected: false, methods: [],
    });
    const targets = refreshTargets([provider("empty", true), provider("broken", true), provider("last", true), provider("off", false)], ["empty", "broken", "last", "off"]);
    const events: string[] = [];
    const result = await refreshCatalogs({
        refreshCatalog: async (id) => {
            events.push(id);
            if (id === "broken") return { ok: false, reason: "unavailable" };
            return { ok: true, settings: {} };
        },
    }, targets, undefined, async () => { events.push("reload"); }, (name) => { events.push(`progress:${name}`); });
    expect(events).toEqual(["progress:empty", "empty", "reload", "progress:broken", "broken", "reload", "progress:last", "last", "reload"]);
    expect(result.succeeded).toBe(2);
    expect(result.failures).toEqual(["broken: unavailable"]);
});

test("catalog refresh reports reload failures and continues", async () => {
    const provider = (id: string): ProviderStatus => ({ id, name: id, enabled: true, custom: false, connected: false, catalog_connected: false, methods: [] });
    const calls: string[] = [];
    const result = await refreshCatalogs({
        refreshCatalog: async (id) => { calls.push(id); return { ok: true, settings: {} }; },
    }, [provider("first"), provider("second")], undefined, async () => {
        if (calls.length === 1) throw new Error("reload failed");
    }, () => {});
    expect(calls).toEqual(["first", "second"]);
    expect(result.succeeded).toBe(2);
    expect(result.failures).toEqual(["first: could not reload models"]);
});

test("refresh notices count catalog rows for the refreshed providers", () => {
    const settings = {
        model: "one",
        availableModels: [
            { provider: "first", model: "one" },
            { provider: "first", model: "two" },
            { provider: "second", model: "three" },
        ],
    };
    expect(refreshedModelCount(settings, ["first"])).toBe(2);
    expect(refreshedModelCount(settings, ["first", "second"])).toBe(3);
    expect(refreshedModelCount({}, ["first"])).toBeUndefined();
    expect(modelsRefreshedNotice(2)).toBe("Models refreshed. 2 models.");
    expect(modelsRefreshedNotice(1)).toBe("Models refreshed. 1 model.");
    expect(modelsRefreshedNotice(undefined)).toBe("Models refreshed.");
    expect(refreshFailureNotice(3, ["failprov: down"])).toBe("Refreshed 3 providers. failprov: down");
    expect(refreshFailureNotice(1, ["failprov: down"])).toBe("Refreshed 1 provider. failprov: down");
    expect(refreshFailureNotice(0, ["failprov: down"])).toBe("Refresh failed. failprov: down");
});

test("one subscriber follows repeated refreshes on a bridge", () => {
    const bridge = {};
    const events: string[] = [];
    const stop = subscribeCatalogRefresh(bridge, () => {
        const state = catalogRefreshState(bridge);
        events.push(`${state.running ? "running" : "ended"}:${state.notice?.text ?? ""}`);
    });
    try {
        for (let round = 0; round < 2; round += 1) {
            expect(beginCatalogRefresh(bridge, MODELS_REFRESH_OWNER, "Refreshing models…")).toBe(true);
            expect(beginCatalogRefresh(bridge, providerRefreshOwner("other"), "Refreshing models…")).toBe(false);
            updateCatalogRefresh(bridge, MODELS_REFRESH_OWNER, "Refreshing Local models…");
            updateCatalogRefresh(bridge, providerRefreshOwner("other"), "wrong owner");
            endCatalogRefresh(bridge, { tone: "status", text: `Done ${round}` });
            expect(catalogRefreshState(bridge).running).toBe(false);
        }
        expect(events).toEqual([
            "running:Refreshing models…",
            "running:Refreshing Local models…",
            "ended:Done 0",
            "running:Refreshing models…",
            "running:Refreshing Local models…",
            "ended:Done 1",
        ]);
    } finally {
        stop();
    }
});

test("only the latest refresh is kept and its owner clears the result", () => {
    const bridge = {};
    expect(beginCatalogRefresh(bridge, providerRefreshOwner("anthropic"), "Refreshing models…")).toBe(true);
    clearCatalogRefresh(bridge, providerRefreshOwner("anthropic"));
    expect(catalogRefreshState(bridge).running).toBe(true);

    endCatalogRefresh(bridge, { tone: "alert", text: "down" });
    clearCatalogRefresh(bridge, providerRefreshOwner("local"));
    expect(catalogRefreshState(bridge).notice?.text).toBe("down");
    clearCatalogRefresh(bridge, providerRefreshOwner("anthropic"));
    expect(catalogRefreshState(bridge)).toEqual({ owner: undefined, running: false, notice: undefined });

    expect(beginCatalogRefresh(bridge, MODELS_REFRESH_OWNER, "Refreshing models…")).toBe(true);
    endCatalogRefresh(bridge, { tone: "status", text: "first" });
    expect(beginCatalogRefresh(bridge, providerRefreshOwner("anthropic"), "Refreshing models…")).toBe(true);
    endCatalogRefresh(bridge, { tone: "status", text: "second" });
    expect(catalogRefreshState(bridge)).toEqual({
        owner: { kind: "provider", provider: "anthropic" },
        running: false,
        notice: { tone: "status", text: "second" },
    });
    expect(REFRESH_RUNNING_NOTICE).toBe("A refresh is already running.");
});

test("reloads reach the pages currently mounted for the bridge", async () => {
    const bridge = {};
    const calls: string[] = [];
    const leaveOld = registerCatalogReload(bridge, () => { calls.push("old"); });
    const leaveNew = registerCatalogReload(bridge, async () => { calls.push("new"); });
    await reloadCatalogPages(bridge);
    expect(calls).toEqual(["old", "new"]);
    leaveOld();
    await reloadCatalogPages(bridge);
    expect(calls).toEqual(["old", "new", "new"]);
    leaveNew();
    await reloadCatalogPages(bridge);
    expect(calls).toEqual(["old", "new", "new"]);
});
