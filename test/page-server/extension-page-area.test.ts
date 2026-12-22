import { expect, test } from "bun:test";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";

import { parseExtensionPages } from "../../clients/desktop/src/page-server-requests.ts";
import { extensionPageRoutes } from "../../src/page-server/extension-pages.ts";
import { dispatchPageServerRoute } from "../../src/page-server/routes.ts";
import { parseExtensionContributions } from "../../src/extensions/contributions.ts";

const page = { id: "editor", label: "Editor", server: "server.ts", browser: "browser.ts" };

test("@core area wire manifest validation and page list round trip", async () => {
    for (const area of [undefined, "center", "rightPane"] as const) {
        const contribution = { ...page, ...(area === undefined ? {} : { preferred_area: area }) };
        expect(parseExtensionContributions({ pages: [contribution] }, "vera.notes").pages).toEqual([contribution]);
    }
    for (const area of [null, "leftPane", "", true, 1, {}]) {
        expect(() => parseExtensionContributions({ pages: [{ ...page, preferred_area: area }] }, "vera.notes")).toThrow();
    }
    const root = mkdtempSync(join(process.env.VERA_TEST_SCRATCH ?? tmpdir(), "area-wire-"));
    try {
        const directory = join(root, "extension");
        mkdirSync(directory);
        writeFileSync(join(directory, "vera.extension.json"), JSON.stringify({
            id: "vera.notes", version: "1", sdk: "1", entrypoint: "extension.ts", capabilities: [],
            contributes: { pages: [
                { ...page, id: "one", preferred_area: "center", pane: true },
                { ...page, id: "two", preferred_area: "rightPane" },
                { ...page, id: "three" },
            ] },
        }));
        writeFileSync(join(directory, "extension.ts"), "export function activate() {}\n");
        writeFileSync(join(directory, "browser.ts"), "export function mount() {}\n");
        writeFileSync(join(directory, "server.ts"), "export function activatePage() {}\n");
        const routes = await extensionPageRoutes([directory], "", { log: (message) => { throw new Error(message); } });
        const response = await dispatchPageServerRoute(routes, new Request("http://localhost/api/pages"));
        const body = await response.json() as { pages: unknown[] };
        expect(body.pages).toEqual([
            { extensionId: "vera.notes", pageId: "one", label: "Editor", href: "/x/vera.notes/one", pane: true, preferredArea: "center" },
            { extensionId: "vera.notes", pageId: "two", label: "Editor", href: "/x/vera.notes/two", preferredArea: "rightPane" },
            { extensionId: "vera.notes", pageId: "three", label: "Editor", href: "/x/vera.notes/three" },
        ]);
        expect(parseExtensionPages(JSON.parse(JSON.stringify(body.pages)))).toEqual([
            { extensionId: "vera.notes", pageId: "one", label: "Editor", path: "/x/vera.notes/one", pane: true, preferredArea: "center" },
            { extensionId: "vera.notes", pageId: "two", label: "Editor", path: "/x/vera.notes/two", preferredArea: "rightPane" },
            { extensionId: "vera.notes", pageId: "three", label: "Editor", path: "/x/vera.notes/three" },
        ]);
        for (const area of [null, "leftPane", "", true, 1, {}]) {
            expect(parseExtensionPages([{ extensionId: "vera.notes", pageId: "one", label: "Editor", href: "/x/vera.notes/one", preferredArea: area }])).toBeUndefined();
        }
    } finally {
        rmSync(root, { recursive: true, force: true });
    }
});

test("@core a page place accepts only library and reaches the page list", () => {
    const placed = { ...page, place: "library" as const };
    expect(parseExtensionContributions({ pages: [placed] }, "vera.notes").pages).toEqual([placed]);
    for (const place of ["sidebar", "", null, true]) {
        expect(() => parseExtensionContributions({ pages: [{ ...page, place }] }, "vera.notes")).toThrow();
    }
    const entry = { label: "A", href: "/x/vera.notes/editor", extensionId: "vera.notes", pageId: "editor", place: "library" };
    expect(parseExtensionPages([entry])).toEqual([{ label: "A", path: entry.href, extensionId: "vera.notes", pageId: "editor", place: "library" }]);
    expect(parseExtensionPages([{ ...entry, place: "x" }])).toBeUndefined();
});
