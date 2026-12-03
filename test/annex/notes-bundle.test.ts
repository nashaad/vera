import { expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { packWebAssets } from "../../scripts/pack-web.ts";
import { startAnnexServer } from "../../src/annex/server.ts";

test("the Notes page serves a self-contained browser bundle through the annex", async () => {
    const temporary = mkdtempSync(join(tmpdir(), "vera-notes-bundle-"));
    const webRoot = join(temporary, "annex");
    let server: Awaited<ReturnType<typeof startAnnexServer>> | undefined;
    try {
        await packWebAssets(webRoot, { force: true });
        server = await startAnnexServer({
            sessionDirectory: join(temporary, "sessions"),
            webRoot,
            extensionDirectories: [join(import.meta.dir, "../../extensions/notes")],
        });
        const pages = await (await fetch(`${server.url}api/pages`)).json();
        expect(pages).toEqual({
            pages: [{
                extensionId: "vera.notes",
                pageId: "notes",
                label: "Notes",
                href: "/x/vera.notes/notes",
                pane: true,
            }, {
                extensionId: "vera.notes",
                pageId: "editor-preview",
                label: "Notes editor",
                href: "/x/vera.notes/editor-preview",
                pane: true,
            }],
        });
        const route = `${server.url}x/vera.notes/notes/api/bundle`;
        const [first, second] = await Promise.all([fetch(route), fetch(route)]);
        expect(first.status).toBe(200);
        expect(first.headers.get("content-type")).toBe("text/javascript; charset=utf-8");
        expect(first.headers.get("cache-control")).toBe("no-cache");
        const etag = first.headers.get("etag");
        expect(etag).toBeTruthy();
        const source = await first.text();
        expect(await second.text()).toBe(source);
        const unchanged = await fetch(route, { headers: { "if-none-match": etag! } });
        expect(unchanged.status).toBe(304);
        expect(unchanged.headers.get("etag")).toBe(etag);
        expect(source).toContain("Search words");
        expect(source).toContain("New note");
        expect(new Bun.Transpiler({ loader: "js" }).scanImports(source)).toEqual([]);
    } finally {
        await server?.close();
        rmSync(temporary, { recursive: true, force: true });
    }
});
