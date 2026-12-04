import { expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { bundleRelease } from "../../src/release/bundle.ts";
import { resolveOpenTuiExport } from "../../src/release/opentui-path.ts";

test("@core OpenTUI package exports select Bun and reject invalid targets", () => {
    const root = mkdtempSync(join(tmpdir(), "vera-opentui-path-"));
    try {
        const tui = join(root, "node_modules", "@opentui", "core");
        mkdirSync(tui, { recursive: true });
        const manifest = join(tui, "package.json");
        writeFileSync(manifest, JSON.stringify({
            exports: {
                ".": { bun: "./crow-core.js", node: "./crow-node.js", import: "./other.js" },
                "./testing": "./crow-testing.js",
                "./parser.worker": { import: "./crow-worker.js" },
            },
        }));
        writeFileSync(join(tui, "crow-node.js"), "export const crow = 1;");
        writeFileSync(join(tui, "crow-core.js"), "export const crow = 1;");
        expect(resolveOpenTuiExport(root, ".")).toBe(join(tui, "crow-core.js"));
        expect(resolveOpenTuiExport(root, ".")).toBe(Bun.resolveSync("@opentui/core", root));
        expect(resolveOpenTuiExport(root, "./testing")).toBe(join(tui, "crow-testing.js"));
        expect(resolveOpenTuiExport(root, "./parser.worker")).toBe(join(tui, "crow-worker.js"));
        const nodeRoot = join(root, "node-first");
        const nodeTui = join(nodeRoot, "node_modules", "@opentui", "core");
        mkdirSync(nodeTui, { recursive: true });
        writeFileSync(join(nodeTui, "crow-node.js"), "export const crow = 1;");
        writeFileSync(join(nodeTui, "crow-core.js"), "export const crow = 1;");
        writeFileSync(join(nodeTui, "package.json"), JSON.stringify({
            name: "@opentui/core",
            exports: { ".": { node: "./crow-node.js", bun: "./crow-core.js" } },
        }));
        expect(resolveOpenTuiExport(nodeRoot, ".")).toBe(join(nodeTui, "crow-node.js"));
        expect(resolveOpenTuiExport(nodeRoot, ".")).toBe(Bun.resolveSync("@opentui/core", nodeRoot));
        writeFileSync(manifest, JSON.stringify({ exports: { ".": { bun: ["./crow-core.js"], node: "./crow-node.js" } } }));
        expect(() => resolveOpenTuiExport(root, ".")).toThrow("export arrays are not supported");
        writeFileSync(manifest, JSON.stringify({ exports: { ".": { bun: "./../../outside.js" } } }));
        expect(() => resolveOpenTuiExport(root, ".")).toThrow("export escapes its directory");
        expect(() => resolveOpenTuiExport(root, "./testing")).toThrow("no usable Bun export");
    } finally {
        rmSync(root, { recursive: true, force: true });
    }
});

test("@core release bundle resolves OpenTUI exports at build time and runtime", async () => {
    const root = mkdtempSync(join(tmpdir(), "vera-opentui-exports-"));
    const workspace = mkdtempSync(join(tmpdir(), "vera-opentui-workspace-"));
    try {
        const tui = join(root, "node_modules", "@opentui", "core");
        mkdirSync(tui, { recursive: true });
        const manifest = (core: string, testing: string): string => JSON.stringify({
            name: "@opentui/core",
            type: "module",
            exports: {
                ".": { bun: `./${core}`, default: "./wrong.js" },
                "./testing": { bun: `./${testing}`, default: "./wrong.js" },
            },
        });
        writeFileSync(join(tui, "package.json"), manifest("first-core.js", "first-testing.js"));
        writeFileSync(join(tui, "first-core.js"), 'export const identity = "first-core";');
        writeFileSync(join(tui, "first-testing.js"), 'export const identity = "first-testing";');
        writeFileSync(join(tui, "second-core.js"), 'export const identity = "second-core";');
        writeFileSync(join(tui, "second-testing.js"), 'export const identity = "second-testing";');
        const entry = join(root, "probe.ts");
        writeFileSync(entry, [
            'import { identity as core } from "@opentui/core";',
            'import { identity as testing } from "@opentui/core/testing";',
            'console.log(`${core} ${testing}`);',
        ].join("\n"));

        await bundleRelease(root, root, entry);
        writeFileSync(join(tui, "package.json"), manifest("second-core.js", "second-testing.js"));
        const executable = process.platform === "win32" ? "vera-bin.exe" : "vera-bin";
        const child = Bun.spawn([join(root, executable)], {
            cwd: workspace,
            env: { ...process.env, NODE_PATH: "" },
            stdout: "pipe",
            stderr: "pipe",
        });
        const [stdout, stderr, exit] = await Promise.all([
            new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited,
        ]);
        expect({ exit, stderr, stdout: stdout.trim() }).toEqual({
            exit: 0,
            stderr: "",
            stdout: "second-core second-testing",
        });
    } finally {
        rmSync(root, { recursive: true, force: true });
        rmSync(workspace, { recursive: true, force: true });
    }
}, 30_000);
