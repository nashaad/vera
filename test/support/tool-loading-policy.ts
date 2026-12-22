import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { loadEffectiveVeraConfig } from "../../src/config/effective.ts";
import { configuredTurnPolicy, type ConfiguredTurnPolicy } from "../../src/turn-policy.ts";

/** Loads a Home config holding the given tool_loading value and returns its turn policy. */
export async function policyFromHome(toolLoading: unknown): Promise<ConfiguredTurnPolicy> {
    const root = await mkdtemp(join(tmpdir(), "vera-tool-loading-home-"));
    try {
        const path = join(root, "config.json");
        await writeFile(path, JSON.stringify({ schema_version: 1, model: "stub/example-model", tool_loading: toolLoading }));
        const loaded = loadEffectiveVeraConfig({ path });
        if (loaded === undefined || loaded.diagnostics.length > 0) {
            throw new Error(`the config did not load cleanly: ${JSON.stringify(loaded?.diagnostics)}`);
        }
        return configuredTurnPolicy(loaded.config);
    } finally {
        await rm(root, { recursive: true, force: true });
    }
}
