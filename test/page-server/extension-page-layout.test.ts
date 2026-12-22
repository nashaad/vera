import { expect, test } from "bun:test";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";

import { layoutOfPage, readPageLayout } from "../../clients/page-server/page-layout.ts";
import { parseExtensionContributions } from "../../src/extensions/contributions.ts";
import { extensionPageRoutes } from "../../src/page-server/extension-pages.ts";
import { dispatchPageServerRoute } from "../../src/page-server/routes.ts";

const page = { id: "canvas", label: "Canvas", server: "server.ts", browser: "browser.ts" };

test("@core page layout manifest validation accepts full and omits it otherwise", () => {
    expect(parseExtensionContributions({ pages: [{ ...page, layout: "full" }] }, "vera.canvas").pages)
        .toEqual([{ ...page, layout: "full" }]);
    expect(parseExtensionContributions({ pages: [page] }, "vera.canvas").pages).toEqual([page]);
    expect("layout" in parseExtensionContributions({ pages: [page] }, "vera.canvas").pages[0]!).toBe(false);
    for (const layout of [null, "", "wide", true, 1, {}]) {
        expect(() => parseExtensionContributions({ pages: [{ ...page, layout }] }, "vera.canvas")).toThrow();
    }
});

test("@core page layout reaches the page list summary", async () => {
    const root = mkdtempSync(join(process.env.VERA_TEST_SCRATCH ?? tmpdir(), "page-layout-"));
    try {
        const directory = join(root, "extension");
        mkdirSync(directory);
        writeFileSync(join(directory, "vera.extension.json"), JSON.stringify({
            id: "vera.canvas", version: "1", sdk: "1", entrypoint: "extension.ts", capabilities: [],
            contributes: { pages: [
                { ...page, id: "full", layout: "full" },
                { ...page, id: "column" },
            ] },
        }));
        writeFileSync(join(directory, "extension.ts"), "export function activate() {}\n");
        writeFileSync(join(directory, "browser.ts"), "export function mount() {}\n");
        writeFileSync(join(directory, "server.ts"), "export function activatePage() {}\n");
        const routes = await extensionPageRoutes([directory], "", { log: (message) => { throw new Error(message); } });
        const response = await dispatchPageServerRoute(routes, new Request("http://localhost/api/pages"));
        const body = await response.json() as { pages: { href: string; layout?: string }[] };
        expect(body.pages.map((entry) => [entry.href, entry.layout])).toEqual([
            ["/x/vera.canvas/full", "full"],
            ["/x/vera.canvas/column", undefined],
        ]);
    } finally {
        rmSync(root, { recursive: true, force: true });
    }
});

test("@core page layout lookup finds the page at its path", () => {
    const pages = [
        { href: "/x/vera.canvas/full", layout: "full" as const },
        { href: "/x/vera.canvas/column" },
    ];
    expect(layoutOfPage(pages, "/x/vera.canvas/full")).toBe("full");
    expect(layoutOfPage(pages, "/x/vera.canvas/column")).toBeUndefined();
    expect(layoutOfPage(pages, "/x/vera.canvas/missing")).toBeUndefined();
});

test("@core page layout read falls back to the column when the list fails", async () => {
    const original = globalThis.fetch;
    try {
        globalThis.fetch = (async () => Response.json({ pages: [{ href: "/x/vera.canvas/full", layout: "full" }] })) as unknown as typeof fetch;
        expect(await readPageLayout("/x/vera.canvas/full")).toBe("full");
        globalThis.fetch = (async () => new Response("nope", { status: 500 })) as unknown as typeof fetch;
        expect(await readPageLayout("/x/vera.canvas/full")).toBeUndefined();
        globalThis.fetch = (async () => { throw new Error("offline"); }) as unknown as typeof fetch;
        expect(await readPageLayout("/x/vera.canvas/full")).toBeUndefined();
    } finally {
        globalThis.fetch = original;
    }
});
