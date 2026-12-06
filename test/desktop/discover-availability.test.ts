import { expect, test } from "bun:test";
import { discoverModels, sharedDiscoverModels } from "../../clients/ui/src/models/discover.ts";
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
    expect(sharedDiscoverModels(models, providers)).toEqual([{ model: "a", provider: "one" }]);
    expect(sharedDiscoverModels(undefined, providers)).toEqual([]);
});
