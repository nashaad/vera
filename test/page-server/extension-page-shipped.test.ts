import { expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { parseExtensionPages } from "../../clients/desktop/src/page-server-requests.ts";
import { SHIPPED_EXTENSIONS_DIRECTORY } from "../../src/extensions/included.ts";
import { extensionPageRoutes } from "../../src/page-server/extension-pages.ts";
import { dispatchPageServerRoute } from "../../src/page-server/routes.ts";

async function listedPages(directories: readonly string[]) {
    const routes = await extensionPageRoutes(directories, "", { log: (message) => { throw new Error(message); } });
    const response = await dispatchPageServerRoute(routes, new Request("http://localhost/api/pages"));
    const body = await response.json() as { pages: unknown[] };
    return parseExtensionPages(body.pages) ?? [];
}

function writeExtension(directory: string, id: string): void {
    mkdirSync(directory, { recursive: true });
    writeFileSync(join(directory, "vera.extension.json"), JSON.stringify({
        id, version: "1", sdk: "1", entrypoint: "extension.ts", capabilities: [], shipped: true,
        contributes: { pages: [{ id: "page", label: "Page", server: "server.ts", browser: "browser.ts", pane: true, shipped: true }] },
    }));
    writeFileSync(join(directory, "extension.ts"), "export function activate() {}\n");
    writeFileSync(join(directory, "browser.ts"), "export function mount() {}\n");
    writeFileSync(join(directory, "server.ts"), "export function activatePage() {}\n");
}

test("@core only a page from Vera's own extensions directory is listed as shipped", async () => {
    const root = mkdtempSync(join(process.env.VERA_TEST_SCRATCH ?? tmpdir(), "shipped-page-"));
    try {
        // The manifest asks to be shipped and borrows the name of a shipped extension.
        const installed = join(root, "installed");
        writeExtension(installed, "vera.notes");
        const [page] = await listedPages([installed]);
        expect(page?.pageId).toBe("page");
        expect(page).not.toHaveProperty("shipped");

        const [notes] = await listedPages([join(SHIPPED_EXTENSIONS_DIRECTORY, "notes")]);
        expect(notes?.shipped).toBe(true);

        const link = join(root, "notes-link");
        symlinkSync(join(SHIPPED_EXTENSIONS_DIRECTORY, "notes"), link);
        expect((await listedPages([link]))[0]?.shipped).toBe(true);
    } finally {
        rmSync(root, { recursive: true, force: true });
    }
});
