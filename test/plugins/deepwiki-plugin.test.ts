import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { installPlugin, listPlugins } from "../../src/plugins/manager.ts";

let roots: string[] = [];
const originalHome = process.env.VERA_HOME;

afterEach(() => {
    for (const root of roots) rmSync(root, { recursive: true, force: true });
    roots = [];
    if (originalHome === undefined) delete process.env.VERA_HOME;
    else process.env.VERA_HOME = originalHome;
});

test("the DeepWiki plugin installs without auth or secrets", () => {
    const root = mkdtempSync(join(tmpdir(), "vera-deepwiki-plugin-"));
    roots.push(root);
    process.env.VERA_HOME = root;
    const source = join(import.meta.dir, "../../examples/plugins/deepwiki");

    const preview = installPlugin(source, { dry_run: true });
    expect(preview.preview).toMatchObject({
        name: "deepwiki",
        version: "0.1.0",
        warnings: [],
        ignored: [],
    });
    expect(preview.preview.components.skills).toHaveLength(6);
    expect(preview.preview.mcp.servers).toMatchObject([
        { name: "deepwiki", transport: "http" },
    ]);
    expect(preview.preview.mcp.servers[0]?.config).toEqual({
        url: "https://mcp.deepwiki.com/mcp",
    });
    expect(preview.preview.mcp.skipped).toEqual([]);
    expect(preview.preview.mcp.notes).toEqual([]);

    const installed = installPlugin(source);
    expect(installed.noop).toBe(false);
    expect(listPlugins().plugins.map((entry) => entry.record.name)).toEqual(["deepwiki"]);
});
