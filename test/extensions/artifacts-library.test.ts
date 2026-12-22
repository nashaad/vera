import { expect, test } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { VeraPageApi, VeraPageRouteHandler } from "../../src/sdk/pages.ts";
import { markdownBlocks } from "../../src/page-server/markdown-blocks.ts";
import { libraryItems, markdownExcerpt } from "../../extensions/artifacts/library-items.ts";
import { activatePage } from "../../extensions/artifacts/page-server.ts";
import { writeArtifact } from "../../extensions/artifacts/artifact-store.ts";

function temporaryRoot(): string {
    return mkdtempSync(join(tmpdir(), "vera-artifact-library-"));
}

function routesFor(root: string): Map<string, VeraPageRouteHandler> {
    const routes = new Map<string, VeraPageRouteHandler>();
    activatePage({
        extensionId: "vera.artifacts",
        pageId: "artifacts",
        storage: { profile: root, machine: root },
        editors: { list: () => ({ pages: [], nextOffset: null }) },
        route: (path: string, handler: VeraPageRouteHandler) => routes.set(path, handler),
        markdownBlocks,
        host: {
            request: async () => "queued",
            call: async () => { throw new Error("Unexpected extension call"); },
        },
    } as VeraPageApi);
    return routes;
}

test("the library items route lists artifacts with id, title, query and excerpt", async () => {
    const root = temporaryRoot();
    writeArtifact(root, { sessionId: "s1", name: "plan" }, "# Launch plan\n\nShip the **library** view first.");
    const handler = routesFor(root).get("library-items");
    expect(handler).toBeDefined();
    const response = await handler!(new Request("http://page-server/api/library-items?limit=5"), new URL("http://page-server/api/library-items?limit=5"));
    const body = await response.json() as { items: Record<string, unknown>[]; total: number };
    expect(body.total).toBe(1);
    expect(body.items).toEqual([{
        id: "s1/plan",
        title: "Launch plan",
        updatedAt: expect.any(String),
        query: { session: "s1", artifact: "plan" },
        excerpt: "Ship the library view first.",
    }]);
    expect(body.items[0]).not.toHaveProperty("previewPath");
});

test("the library items route defaults to 50 and caps the limit at 200", async () => {
    const root = temporaryRoot();
    writeArtifact(root, { sessionId: "s1", name: "plan" }, "# Plan");
    const handler = routesFor(root).get("library-items")!;
    const url = new URL("http://page-server/api/library-items?limit=100000");
    const body = await (await handler(new Request(url.href), url)).json() as { total: number };
    expect(body.total).toBe(1);
});

test("library items come newest first across sessions", () => {
    const root = temporaryRoot();
    writeArtifact(root, { sessionId: "s1", name: "older" }, "# Older");
    writeArtifact(root, { sessionId: "s2", name: "newer" }, "# Newer");
    const page = libraryItems(root, 10);
    expect(page.items.map((item) => item.id)).toEqual(["s2/newer", "s1/older"]);
});

test("a markdown excerpt drops heading marks, emphasis, links and quotes", () => {
    const markdown = [
        "# Title line",
        "",
        "> A quoted *note* with `code` and a [link to the spec](https://example.com/spec).",
        "",
        "## Second heading",
        "![diagram](https://example.com/d.png) then   spaced\n\n\tout.",
    ].join("\n");
    expect(markdownExcerpt(markdown)).toBe(
        "A quoted note with code and a link to the spec. Second heading diagram then spaced out.",
    );
});

test("a markdown excerpt is cut to 240 characters", () => {
    const excerpt = markdownExcerpt(`# T\n\n${"word ".repeat(200)}`);
    expect(excerpt).toHaveLength(240);
});

test("a markdown excerpt of a title-only artifact is empty", () => {
    expect(markdownExcerpt("# Only a title")).toBe("");
});
