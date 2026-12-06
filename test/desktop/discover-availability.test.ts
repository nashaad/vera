import { expect, test } from "bun:test";
import { discoverModels, discoverProviderChoice, discoverProviderOrder } from "../../clients/ui/src/models/discover.ts";
import type { ModelEntry, ModelSettings } from "../../clients/ui/src/models/settings.ts";
import type { ProviderStatus } from "../../clients/ui/src/protocol/bridge.ts";

function entry(provider: string, model: string, available = true): ModelEntry {
    return { provider, model, label: model, available, verified: true, hidden: false, recommended: false, onPareto: false, levels: [], defaultLevel: undefined };
}
function provider(id: string, connected: boolean, enabled: boolean): ProviderStatus {
    return { id, name: id, connected, enabled, catalog_connected: connected, custom: false, methods: [] };
}

test("Discover lists the models available on connected enabled providers", () => {
    const models: ModelSettings = { model: "a", efforts: [], shortlist: [], catalog: [entry("one", "a"), entry("one", "unavailable", false), entry("two", "b"), entry("three", "c")] };
    const providers = [provider("one", true, true), provider("two", false, true), provider("three", true, false)];
    expect(discoverModels(models, providers).map((row) => row.model)).toEqual(["a"]);
    expect(discoverModels(undefined, providers)).toEqual([]);
});

test("provider choice uses the chat's provider and otherwise the Settings order", () => {
    const matches = [entry("zeta", "same"), entry("alpha", "same"), entry("beta", "same")];
    expect(discoverProviderOrder(matches, ["beta", "alpha"]).map((row) => row.provider)).toEqual(["beta", "alpha", "zeta"]);
    expect(discoverProviderChoice(matches, "zeta", ["beta", "alpha"])).toBe("zeta");
    expect(discoverProviderChoice(matches, "missing", ["beta", "alpha"])).toBe("beta");
    expect(discoverProviderChoice([], "beta", ["beta"])).toBeUndefined();
});
