import { expect, test } from "bun:test";
import { existsSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { packRunnableRelease } from "../../scripts/pack-release.ts";

const sourceRoot = resolve(import.meta.dir, "../..");

test("runnable releases contain the Markdown editor and build the Notes browser page", async () => {
    const scratch = mkdtempSync(join(tmpdir(), "vera-release-notes-"));
    try {
        const { releaseRoot } = await packRunnableRelease({ prefix: scratch, cwd: sourceRoot, sourceRoot });
        const result = await Bun.build({
            entrypoints: [join(releaseRoot, "extensions/notes/browser/main.ts")],
            target: "browser",
            format: "esm",
            splitting: false,
        });
        expect(result.success, result.logs.map(String).join("\n")).toBe(true);
        expect(result.outputs.length).toBeGreaterThan(0);
        const editor = join(releaseRoot, "packages/markdown-editor");
        expect(readdirSync(editor).filter((name) => name !== "node_modules").sort()).toEqual(["LICENSE", "package.json", "src"]);
        expect(existsSync(join(editor, "src/index.ts"))).toBe(true);
        expect(existsSync(join(releaseRoot, "extensions/notes/editor.html"))).toBe(true);
    } finally {
        rmSync(scratch, { recursive: true, force: true });
    }
}, 120_000);
