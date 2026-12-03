import { expect, test } from "bun:test";

import { refreshCatalogs, refreshTargets } from "../../clients/ui/src/models/catalog-refresh.ts";
import type { ProviderStatus } from "../../clients/ui/src/protocol/bridge.ts";

test("catalog refresh visits every enabled refreshable provider and reloads after failures", async () => {
    const provider = (id: string, enabled: boolean): ProviderStatus => ({
        id, name: id, enabled, custom: false, connected: false, catalog_connected: false, methods: [],
    });
    const targets = refreshTargets([provider("empty", true), provider("broken", true), provider("last", true), provider("off", false)], ["empty", "broken", "last", "off"]);
    const events: string[] = [];
    const failures = await refreshCatalogs({
        refreshCatalog: async (id) => {
            events.push(id);
            if (id === "broken") return { ok: false, reason: "unavailable" };
            return { ok: true, settings: {} };
        },
    }, targets, undefined, async () => { events.push("reload"); }, (name) => { events.push(`progress:${name}`); });
    expect(events).toEqual(["progress:empty", "empty", "reload", "progress:broken", "broken", "reload", "progress:last", "last", "reload"]);
    expect(failures).toEqual(["broken: unavailable"]);
});

test("catalog refresh reports reload failures and continues", async () => {
    const provider = (id: string): ProviderStatus => ({ id, name: id, enabled: true, custom: false, connected: false, catalog_connected: false, methods: [] });
    const calls: string[] = [];
    const failures = await refreshCatalogs({
        refreshCatalog: async (id) => { calls.push(id); return { ok: true, settings: {} }; },
    }, [provider("first"), provider("second")], undefined, async () => {
        if (calls.length === 1) throw new Error("reload failed");
    }, () => {});
    expect(calls).toEqual(["first", "second"]);
    expect(failures).toEqual(["first: could not reload models"]);
});
