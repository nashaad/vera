import { expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { loadEffectiveVeraConfig } from "../src/config/effective.ts";

const PERMISSION_RULES: readonly { readonly name: string; readonly when: { readonly tool: string }; readonly then: "deny" }[] = [
    { name: "no-grep", when: { tool: "grep" }, then: "deny" },
];

function loadWith(toolLoading: unknown) {
    const root = mkdtempSync(join(tmpdir(), "vera-tool-loading-recovery-"));
    try {
        const path = join(root, "config.json");
        writeFileSync(path, JSON.stringify({
            schema_version: 1,
            model: "stub/example-model",
            permission_rules: PERMISSION_RULES,
            tool_loading: toolLoading,
        }));
        return loadEffectiveVeraConfig({ path });
    } finally {
        rmSync(root, { recursive: true, force: true });
    }
}

test("@core a bad value in one tool entry drops only that entry and keeps the rest", () => {
    const loaded = loadWith({ groups: { web: "off" }, tools: { bash: "sometimes", web_fetch: "always" } });
    expect(loaded?.setupRequired).toBe(false);
    expect(loaded?.config.permission_rules?.map(({ when, then }) => ({ when, then }))).toEqual(PERMISSION_RULES.map(({ when, then }) => ({ when, then })));
    expect(loaded?.config.tool_loading).toEqual({ groups: { web: "off" }, tools: { web_fetch: "always" } });
    expect(loaded?.diagnostics.map((item) => item.field)).toEqual(["tool_loading.tools.bash"]);
});

test("@core a tool_loading that is not an object is dropped and reported, and the rest loads", () => {
    const loaded = loadWith("web off");
    expect(loaded?.setupRequired).toBe(false);
    expect(loaded?.config.permission_rules?.map(({ when, then }) => ({ when, then }))).toEqual(PERMISSION_RULES.map(({ when, then }) => ({ when, then })));
    expect(loaded?.config.tool_loading).toBeUndefined();
    expect(loaded?.diagnostics.map((item) => item.field)).toEqual(["tool_loading"]);
});
