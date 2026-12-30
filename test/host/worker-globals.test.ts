import { expect, test } from "bun:test";

import { WorkerGlobals } from "../../src/host/pool/worker-globals.ts";
import type { WorkerControlLink } from "../../src/host/pool/worker-link.ts";

const model = { provider: "stub", model: "stub-model", label: "Stub", description: "" };

test("the last catalog stays listed while a change is being refetched", async () => {
    let fetched = { models: [model], providerCatalogs: [], refreshableProviders: [] };
    let requests = 0;
    const peer = {
        request: async () => {
            requests += 1;
            return fetched;
        },
    } as unknown as WorkerControlLink;
    const globals = new WorkerGlobals(peer, "/nonexistent", "/nonexistent/config.json", "/nonexistent/preferences.json");
    await globals.ensureCatalog();

    for (const kind of ["config", "catalog", "pool", "auth"] as const) {
        await globals.changed(kind);
        expect(globals.models()).toEqual([model]);
        expect(globals.hasCatalog()).toBe(true);
    }

    const next = { ...model, model: "stub-next" };
    fetched = { ...fetched, models: [next] };
    await globals.ensureCatalog();
    expect(globals.models()).toEqual([next]);
    expect(requests).toBe(2);
});
