import { expect, test } from "bun:test";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { loadVeraConfig, VeraConfigError } from "../src/config.ts";
import { loadEffectiveVeraConfig } from "../src/config/effective.ts";

function writeConfig(tool_loading: unknown): string {
    const path = join(mkdtempSync(join(tmpdir(), "vera-tool-loading-")), "vera.json");
    writeFileSync(path, JSON.stringify({
        schema_version: 1,
        model: "anthropic/example-model",
        tool_loading,
    }));
    return path;
}

function refusalOf(tool_loading: unknown): string {
    try {
        loadVeraConfig({ path: writeConfig(tool_loading) });
    } catch (error) {
        if (error instanceof VeraConfigError) return error.message;
        throw error;
    }
    throw new Error("expected the config to be refused");
}

test("@core tool_loading keeps groups and tools with every value", () => {
    const config = loadVeraConfig({
        path: writeConfig({ groups: { web: "off", "vera.arc": "on_demand" }, tools: { web_fetch: "always" } }),
    });
    expect(config.tool_loading).toEqual({
        groups: { web: "off", "vera.arc": "on_demand" },
        tools: { web_fetch: "always" },
    });
});

test("@core tool_loading refuses an unknown value and names the key", () => {
    expect(refusalOf({ tools: { web_fetch: "sometimes" } })).toContain("tool_loading.tools.web_fetch");
});

test("@core tool_loading refuses a bad shape and names the key", () => {
    expect(refusalOf("off")).toContain("tool_loading");
    expect(refusalOf({ groups: ["web"] })).toContain("tool_loading.groups");
    expect(refusalOf({ groups: { web: "off" }, extras: {} })).toContain("tool_loading.extras");
});

test("@core tool_loading keeps an unknown name without refusing it", () => {
    const config = loadVeraConfig({ path: writeConfig({ tools: { not_installed_tool: "off" } }) });
    expect(config.tool_loading?.tools).toEqual({ not_installed_tool: "off" });
});

test("@core a damaged tool_loading entry in a hand-edited file drops only that entry", () => {
    const effective = loadEffectiveVeraConfig({
        path: writeConfig({ groups: { web: "sometimes", files_shell: "off" } }),
    });
    expect(effective?.config.tool_loading).toEqual({ groups: { files_shell: "off" } });
    expect(effective?.diagnostics.map((item) => item.field)).toContain("tool_loading.groups.web");
});
