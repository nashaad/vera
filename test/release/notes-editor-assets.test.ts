import { expect, test } from "bun:test";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { packRunnableRelease } from "../../scripts/pack-release.ts";
import { startAnnexServer } from "../../src/annex/server.ts";
import { packedAnnexRoot } from "../../src/release/layout.ts";

const root = resolve(import.meta.dir, "../..");

test("source and packed Notes browser and server bundles build", async () => {
    const scratch = mkdtempSync(join(tmpdir(), "notes-release-"));
    try {
        const { releaseRoot } = await packRunnableRelease({ prefix: scratch, cwd: root, sourceRoot: root });
        for (const entry of [
            "extensions/notes/editor.html",
            "extensions/notes/blocks.ts",
            "extensions/notes/browser/tab-document.ts",
            "extensions/notes/browser/links.ts",
            "extensions/notes/image-host.ts",
            "extensions/notes/page-images.ts",
            "packages/notes/src/remote.ts",
        ]) {
            expect(existsSync(join(releaseRoot, entry))).toBe(true);
        }
        for (const directory of [root, releaseRoot]) {
            for (const entry of ["extensions/notes/browser/main.ts"]) {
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

test("packed Notes page servers build and serve the Notes bundle", async () => {
    const scratch = mkdtempSync(join(tmpdir(), "notes-packed-servers-"));
    try {
        const { releaseRoot } = await packRunnableRelease({ prefix: scratch, cwd: root, sourceRoot: root });
        const server = await startAnnexServer({
            webRoot: packedAnnexRoot(releaseRoot),
            sessionDirectory: join(scratch, "sessions"),
            extensionDirectories: [join(releaseRoot, "extensions/notes")],
        });
        try {
            for (const key of ["vera.notes/notes"]) {
                const url = `${server.url}x/${key}/api/bundle`;
                const page = await fetch(`${server.url}x/${key}/api/editor?note=sample`);
                expect(page.headers.get("content-type")).toContain("text/html");
                expect(await page.text()).toContain("data:text/javascript;base64,");
                const first = await fetch(url);
                expect(first.status).toBe(200);
                const content = await first.text();
                expect(content.length).toBeGreaterThan(10_000);
                const etag = first.headers.get("etag");
                expect(etag).toBeTruthy();
                const cached = await fetch(url, { headers: { "if-none-match": etag! } });
                expect(cached.status).toBe(304);
            }
        } finally { await server.close(); }
    } finally { rmSync(scratch, { recursive: true, force: true }); }
}, 120000);
