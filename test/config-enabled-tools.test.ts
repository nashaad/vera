import { expect, test } from "bun:test";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { loadVeraConfig, VeraConfigError } from "../src/config.ts";
import { configuredTurnPolicy } from "../src/turn-policy.ts";

function configPath(): string {
    return join(mkdtempSync(join(tmpdir(), "vera-enabled-tools-")), "vera.json");
}

test("@core enabled_tools parses names that switch off-by-default tools on", () => {
    const path = configPath();
    writeFileSync(path, JSON.stringify({
        schema_version: 1,
        model: "anthropic/example-model",
        enabled_tools: [" note_read ", "note_patch"],
    }));

    const config = loadVeraConfig({ path });
    expect(config.enabled_tools).toEqual(["note_read", "note_patch"]);
    expect(configuredTurnPolicy(config)).toMatchObject({
        enabledTools: ["note_read", "note_patch"],
    });
});

test("@core enabled_tools rejects duplicates and non-strings", () => {
    for (const enabled_tools of [
        ["note_read", "note_read"],
        ["note_read", 2],
        ["   "],
    ]) {
        const path = configPath();
        writeFileSync(path, JSON.stringify({
            schema_version: 1,
            model: "anthropic/example-model",
            enabled_tools,
        }));
        expect(() => loadVeraConfig({ path })).toThrow(VeraConfigError);
    }
});
