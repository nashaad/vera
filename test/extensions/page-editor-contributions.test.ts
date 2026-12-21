import { expect, test } from "bun:test";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { extensionPageRoutes } from "../../src/page-server/extension-pages.ts";
import { dispatchPageServerRoute } from "../../src/page-server/routes.ts";
import { ExtensionContributionError, parseExtensionContributions } from "../../src/extensions/contributions.ts";

const basePage = { id: "editor", label: "Editor", server: "server.ts", browser: "browser.ts" };

test("@core editor_for accepts extension IDs without requiring installation", () => {
    for (const editorFor of ["vera.notes", "uninstalled.extension", "a-b_c.1"]) {
        expect(parseExtensionContributions({ pages: [{ ...basePage, editor_for: editorFor }] }, "acme.editor").pages)
            .toEqual([{ ...basePage, editor_for: editorFor }]);
    }
    for (const editorFor of ["", " Vera.notes", "Vera.notes", "vera..notes", "vera/notes", true, null, 42]) {
        expect(() => parseExtensionContributions({ pages: [{ ...basePage, editor_for: editorFor }] }, "acme.editor"))
            .toThrow(ExtensionContributionError);
    }
    expect(parseExtensionContributions({ pages: [basePage] }, "acme.editor").pages).toEqual([basePage]);
});

test("@core editor discovery is owner-bound, paginated, and excludes failed pages", async () => {
    const root = mkdtempSync(join(tmpdir(), "vera-editor-pages-"));
    function extension(id: string, pages: readonly Record<string, unknown>[]): string {
        const directory = join(root, id);
        mkdirSync(directory);
        writeFileSync(join(directory, "vera.extension.json"), JSON.stringify({
            id, version: "1", sdk: "1", entrypoint: "extension.ts", capabilities: [],
            contributes: { pages },
        }));
        writeFileSync(join(directory, "extension.ts"), "export function activate() {}\n");
        writeFileSync(join(directory, "browser.ts"), "export function mount() {}\n");
        writeFileSync(join(directory, "server.ts"), `
            export function activatePage(page) {
                page.route("editors", (_request, url) => {
                    try {
                        return Response.json(page.editors.list({
                            offset: Number(url.searchParams.get("offset") ?? 0),
                            limit: Number(url.searchParams.get("limit") ?? 50),
                            extensionId: url.searchParams.get("extensionId"),
                        }));
                    } catch {
                        return new Response("Invalid pagination", { status: 400 });
                    }
                });
            }
        `);
        return directory;
    }
    try {
        const owner = extension("vera.notes", [{ ...basePage, id: "notes", label: "Notes" }]);
        const other = extension("acme.other", [{ ...basePage, id: "other", label: "Other" }]);
        const editors = extension("acme.editors", [
            { ...basePage, id: "plain", label: "Plain", editor_for: "vera.notes" },
            { ...basePage, id: "rich", label: "Rich", editor_for: "vera.notes" },
            { ...basePage, id: "other", label: "Other editor", editor_for: "acme.other" },
            { ...basePage, id: "unavailable", browser: "missing.ts", editor_for: "vera.notes" },
        ]);
        const failures: string[] = [];
        const routes = await extensionPageRoutes([owner, other, editors], "<html></html>", { log: (line) => failures.push(line) });
        const get = async (path: string): Promise<Response> =>
            dispatchPageServerRoute(routes, new Request(`http://localhost${path}`));

        expect(failures).toHaveLength(1);
        const first = await (await get("/x/vera.notes/notes/api/editors?limit=1&extensionId=acme.other")).json();
        expect(first).toEqual({
            pages: [{ extensionId: "acme.editors", pageId: "plain", title: "Plain" }],
            nextOffset: 1,
        });
        const second = await (await get("/x/vera.notes/notes/api/editors?limit=1&offset=1")).json();
        expect(second).toEqual({
            pages: [{ extensionId: "acme.editors", pageId: "rich", title: "Rich" }],
            nextOffset: null,
        });
        expect(await (await get("/x/acme.other/other/api/editors")).json()).toEqual({
            pages: [{ extensionId: "acme.editors", pageId: "other", title: "Other editor" }],
            nextOffset: null,
        });
        for (const query of ["limit=0", "limit=101", "limit=1.5", "offset=-1", "offset=Infinity"]) {
            expect((await get(`/x/vera.notes/notes/api/editors?${query}`)).status).toBe(400);
        }
    } finally {
        rmSync(root, { recursive: true, force: true });
    }
});
