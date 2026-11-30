import { expect, test } from "bun:test";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { packRunnableRelease } from "../../scripts/pack-release.ts";

const root = resolve(import.meta.dir, "../..");

test("source and packed Notes browser and server bundles build", async () => {
    const scratch = mkdtempSync(join(tmpdir(), "notes-source-release-"));
    try {
        const { releaseRoot } = await packRunnableRelease({ prefix: scratch, cwd: root, sourceRoot: root });
        for (const entry of [
            "extensions/notes/blocks.ts",
            "extensions/notes/browser/image-view.ts",
            "extensions/notes/browser/links.ts",
            "extensions/notes/image-host.ts",
            "extensions/notes/page-images.ts",
            "packages/notes/src/preview.ts",
        ]) {
            expect(existsSync(join(releaseRoot, entry))).toBe(true);
        }
        for (const directory of [root, releaseRoot]) {
            for (const entry of ["extensions/notes-source/browser/main.ts", "extensions/notes/browser/main.ts"]) {
                const result = await Bun.build({ entrypoints: [join(directory, entry)], target: "browser", format: "esm", splitting: false });
                expect(result.success, result.logs.map(String).join("\n")).toBe(true);
            }
            for (const entry of ["extensions/notes/extension.ts", "extensions/notes/page-server.ts"]) {
                const result = await Bun.build({ entrypoints: [join(directory, entry)], target: "bun", format: "esm", splitting: false });
                expect(result.success, result.logs.map(String).join("\n")).toBe(true);
            }
        }
    } finally { rmSync(scratch, { recursive: true, force: true }); }
}, 120000);
