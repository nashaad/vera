import { expect, test } from "bun:test";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { loadVeraConfig, updateVeraConfigDefaults } from "../src/config.ts";
import { parseHostRequest } from "../src/host/protocol.ts";
import type { ToolLoadingPatch } from "../src/host/tool-settings.ts";
import { configuredToolLoading } from "../src/turn-policy.ts";

const BASE = { schema_version: 1, model: "stub/example-model", approval_mode: "auto" };

interface SavedConfig {
    readonly path: string;
    save(patch: ToolLoadingPatch): void;
    read(): Promise<Record<string, unknown>>;
}

async function withConfig(extra: object, run: (config: SavedConfig) => Promise<void>): Promise<void> {
    const root = await mkdtemp(join(tmpdir(), "vera-tool-loading-patch-"));
    const path = join(root, "config.json");
    await writeFile(path, JSON.stringify({ ...BASE, ...extra }));
    try {
        await run({
            path,
            save: (patch) => void updateVeraConfigDefaults({ tool_loading: patch }, { path }),
            read: async () => JSON.parse(await readFile(path, "utf8")) as Record<string, unknown>,
        });
    } finally {
        await rm(root, { recursive: true, force: true });
    }
}

test("@core a tool_loading patch merges by entry and keeps everything else", async () => {
    await withConfig({
        updates: "manual",
        context_limit: 65_536,
        enabled_tools: ["bash"],
        tool_loading: { groups: { web: "off", "mcp:gone": "off" }, tools: { nobody: "always" } },
    }, async ({ save, read }) => {
        save({ groups: { "vera.arc": "off" }, tools: { read: "off" } });
        expect(await read()).toMatchObject({
            updates: "manual",
            context_limit: 65_536,
            enabled_tools: ["bash"],
            tool_loading: {
                groups: { web: "off", "mcp:gone": "off", "vera.arc": "off" },
                tools: { nobody: "always", read: "off" },
            },
        });
    });
});

test("@core null removes an entry, and empty blocks are dropped", async () => {
    await withConfig({ tool_loading: { groups: { web: "off" }, tools: { read: "off" } } }, async ({ save, read }) => {
        save({ tools: { read: null } });
        expect((await read()).tool_loading).toEqual({ groups: { web: "off" } });
        save({ groups: { web: null } });
        expect("tool_loading" in await read()).toBe(false);
    });
});

test("@core removing a tool's entry also takes its name out of enabled_tools", async () => {
    await withConfig({ enabled_tools: ["bash", "read"] }, async ({ path, save, read }) => {
        save({ tools: { bash: null } });
        expect((await read()).enabled_tools).toEqual(["read"]);
        expect(configuredToolLoading(loadVeraConfig({ path }))?.tools).toEqual({ read: "always" });
        save({ tools: { read: null } });
        expect("enabled_tools" in await read()).toBe(false);
    });
});

test("@core a refused value leaves the file as it was", async () => {
    await withConfig({ tool_loading: { tools: { read: "off" } } }, async ({ path, save }) => {
        const before = await readFile(path, "utf8");
        for (const patch of [{ tools: { read: "sometimes" } }, { groups: { "": "off" } }]) {
            expect(() => save(patch as unknown as ToolLoadingPatch)).toThrow("tool_loading");
        }
        expect(await readFile(path, "utf8")).toBe(before);
    });
});

test("@core names that exist on every object are ordinary entries", async () => {
    await withConfig({}, async ({ path, save, read }) => {
        const patch = JSON.parse('{"groups":{"constructor":"off"},"tools":{"__proto__":"off","toString":"always"}}') as ToolLoadingPatch;
        save(patch);
        const stored = (await read()).tool_loading as { tools: object; groups: object };
        expect(Object.entries(stored.tools)).toEqual([["__proto__", "off"], ["toString", "always"]]);
        expect(Object.entries(stored.groups)).toEqual([["constructor", "off"]]);
        expect(Object.entries(configuredToolLoading(loadVeraConfig({ path }))!.tools))
            .toEqual([["__proto__", "off"], ["toString", "always"]]);
        save(JSON.parse('{"groups":{"constructor":null},"tools":{"__proto__":null,"toString":null}}') as ToolLoadingPatch);
        expect("tool_loading" in await read()).toBe(false);
    });
});

test("@core the host decodes a tool_loading patch and refuses a malformed one", () => {
    const decode = (patch: unknown) => parseHostRequest(JSON.stringify({ type: "override_settings_update", patch }));
    const patch = { toolLoading: { groups: { web: "off" as const }, tools: { read: null } }, contextLimit: 65_536 };
    expect(decode(patch)).toEqual({ type: "override_settings_update", patch });
    for (const toolLoading of [
        null, "off", [], { other: {} }, { groups: [] }, { tools: null },
        { tools: { read: "sometimes" } }, { tools: { read: 1 } }, { tools: { " ": "off" } },
    ]) {
        expect(decode({ toolLoading })).toBeUndefined();
    }
    expect(parseHostRequest('{"type":"list_tool_settings"}')).toEqual({ type: "list_tool_settings" });
});
