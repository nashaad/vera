import { expect, test } from "bun:test";
import { discoverModels, discoverPostCounts, discoverProviderChoice, discoverProviderOrder, groupSharedModels, sharedDiscoverModels } from "../../clients/ui/src/models/discover.ts";
import type { ModelEntry, ModelSettings } from "../../clients/ui/src/models/settings.ts";
import type { ProviderStatus } from "../../clients/ui/src/protocol/bridge.ts";

function entry(provider: string, model: string, available = true): ModelEntry {
    return { provider, model, label: model, available, verified: true, hidden: false, recommended: false, onPareto: false, levels: [], defaultLevel: undefined };
}
function provider(id: string, connected: boolean, enabled: boolean): ProviderStatus {
    return { id, name: id, connected, enabled, catalog_connected: connected, custom: false, methods: [] };
}

test("Discover shares only available model identities on connected enabled providers", () => {
    const models: ModelSettings = { model: "a", efforts: [], shortlist: [], catalog: [entry("one", "a"), entry("one", "unavailable", false), entry("two", "b"), entry("three", "c")] };
    const providers = [provider("one", true, true), provider("two", false, true), provider("three", true, false)];
    expect(discoverModels(models, providers).map((row) => row.model)).toEqual(["a"]);
    expect(sharedDiscoverModels(models, providers, ["a", "b"])).toEqual([{ model: "a", provider: "one" }]);
    expect(sharedDiscoverModels(undefined, providers, ["a"])).toEqual([]);
});

test("sharing sends only the models the current post names", () => {
    const models: ModelSettings = { model: "a", efforts: [], shortlist: [], catalog: [entry("one", "a"), entry("one", "b"), entry("two", "c")] };
    const providers = [provider("one", true, true), provider("two", true, true)];
    expect(sharedDiscoverModels(models, providers, ["b", "missing"])).toEqual([{ model: "b", provider: "one" }]);
    expect(discoverPostCounts(["a", "b", "missing", "b"], discoverModels(models, providers))).toEqual({ mine: 2, total: 3 });
    expect(discoverPostCounts(undefined, discoverModels(models, providers))).toEqual({ mine: 0, total: 0 });
});

test("the exact list groups a model's providers in Settings order", () => {
    const list = [
        { model: "zeta", provider: "one" },
        { model: "alpha", provider: "two" },
        { model: "zeta", provider: "two" },
        { model: "zeta", provider: "one" },
    ];
    expect(groupSharedModels(list, ["two", "one"])).toEqual([
        { model: "zeta", providers: ["two", "one"] },
        { model: "alpha", providers: ["two"] },
    ]);
});

test("provider choice uses the chat's provider and otherwise the Settings order", () => {
    const matches = [entry("zeta", "same"), entry("alpha", "same"), entry("beta", "same")];
    expect(discoverProviderOrder(matches, ["beta", "alpha"]).map((row) => row.provider)).toEqual(["beta", "alpha", "zeta"]);
    expect(discoverProviderChoice(matches, "zeta", ["beta", "alpha"])).toBe("zeta");
    expect(discoverProviderChoice(matches, "missing", ["beta", "alpha"])).toBe("beta");
    expect(discoverProviderChoice([], "beta", ["beta"])).toBeUndefined();
});
