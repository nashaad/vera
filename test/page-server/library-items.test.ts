import { afterAll, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { extensionPageRoutes } from "../../src/page-server/extension-pages.ts";
import { dispatchPageServerRoute, type PageServerRoute } from "../../src/page-server/routes.ts";

const temporaryDirectories: string[] = [];

afterAll(() => {
    for (const directory of temporaryDirectories) {
        rmSync(directory, { recursive: true, force: true });
    }
});

interface PageSpec {
    readonly id: string;
    readonly place?: "library";
    readonly library?: Record<string, unknown>;
    // The body of the page's route handler; `request` and `url` are in scope.
    readonly handler?: string;
    // Extra module code after activatePage's items route, with `page` in scope.
    readonly extra?: string;
}

function shelfExtension(pages: readonly PageSpec[]): string {
    const directory = mkdtempSync(join(tmpdir(), "vera-library-items-"));
    temporaryDirectories.push(directory);
    writeFileSync(join(directory, "vera.extension.json"), JSON.stringify({
        id: "acme.shelf",
        version: "1.0.0",
        sdk: "1",
        entrypoint: "extension.ts",
        capabilities: [],
        contributes: {
            pages: pages.map((page) => ({
                id: page.id,
                label: page.id,
                server: `${page.id}-server.ts`,
                browser: `${page.id}-page.ts`,
                ...(page.place === undefined ? {} : { place: page.place }),
                ...(page.library === undefined ? {} : { library: page.library }),
            })),
        },
    }));
    writeFileSync(join(directory, "extension.ts"), "export function activate() {}\n");
    for (const page of pages) {
        writeFileSync(join(directory, `${page.id}-page.ts`), "export function mount() {}\n");
        writeFileSync(join(directory, `${page.id}-server.ts`), `
export function activatePage(page) {
    page.route("items", async (request, url) => {
        ${page.handler ?? "return Response.json({ items: [], total: 0 });"}
    });
    ${page.extra ?? ""}
}
`);
    }
    return directory;
}

async function routesFor(pages: readonly PageSpec[], log: (message: string) => void = () => {}): Promise<readonly PageServerRoute[]> {
    return extensionPageRoutes([shelfExtension(pages)], "<html></html>", { log });
}

function get(routes: readonly PageServerRoute[], path: string, method = "GET"): Promise<Response> | Response {
    return dispatchPageServerRoute(routes, new Request(`http://localhost${path}`, { method }));
}

// Items for one page, built by a handler body that returns the given JSON.
function itemsHandler(items: readonly unknown[]): string {
    return `return Response.json({ items: ${JSON.stringify(items)}, total: ${items.length} });`;
}

function item(id: string, updatedAt: string, extra: Record<string, unknown> = {}): Record<string, unknown> {
    return { id, title: `Title ${id}`, updatedAt, query: { board: id }, ...extra };
}

const alpha: PageSpec = {
    id: "alpha",
    place: "library",
    library: { items: "items", new: { label: "Drawing", query: { new: "1" } } },
    handler: itemsHandler([
        item("a-new", "2026-12-21T10:00:00.000Z", { preview: "preview?id=a-new&rev=3" }),
        item("a-old", "2026-12-01T10:00:00.000Z", { excerpt: "First words" }),
    ]),
};

const beta: PageSpec = {
    id: "beta",
    place: "library",
    library: { items: "items" },
    handler: itemsHandler([item("b-mid", "2026-12-15T10:00:00.000Z")]),
};

test("the pages summary carries a library page's items and new action", async () => {
    const routes = await routesFor([alpha, { id: "plain" }]);
    const body = await (await get(routes, "/api/pages")) as Response;
    const pages = (await body.json() as { pages: Record<string, unknown>[] }).pages;
    expect(pages.find((page) => page.pageId === "alpha")?.library).toEqual({
        items: "items",
        new: { label: "Drawing", query: { new: "1" } },
    });
    expect(pages.find((page) => page.pageId === "alpha")?.place).toBe("library");
    expect(pages.find((page) => page.pageId === "plain")).not.toHaveProperty("library");
});

test("library items from two pages merge newest first with their page and preview path", async () => {
    const routes = await routesFor([alpha, beta]);
    const answer = await (await get(routes, "/api/library?limit=10") as Response).json() as {
        items: Record<string, unknown>[];
        total: number;
        failed: unknown[];
    };
    expect(answer.items.map((entry) => entry.id)).toEqual(["a-new", "b-mid", "a-old"]);
    expect(answer.items[0]).toEqual({
        extensionId: "acme.shelf",
        pageId: "alpha",
        id: "a-new",
        title: "Title a-new",
        updatedAt: "2026-12-21T10:00:00.000Z",
        query: { board: "a-new" },
        previewPath: "/x/acme.shelf/alpha/api/preview?id=a-new&rev=3",
    });
    expect(answer.total).toBe(3);
    expect(answer.failed).toEqual([]);
});

test("the limit caps the merged list and total still counts every page", async () => {
    const routes = await routesFor([alpha, beta]);
    const answer = await (await get(routes, "/api/library?limit=2") as Response).json() as { items: unknown[]; total: number };
    expect(answer.items).toHaveLength(2);
    expect(answer.total).toBe(3);
});

test("the default limit is 48 and a limit outside 1 to 200 is refused", async () => {
    const routes = await routesFor([alpha]);
    const defaulted = await (await get(routes, "/api/library") as Response).json() as { items: unknown[] };
    expect(defaulted.items).toHaveLength(2);
    expect((await get(routes, "/api/library?limit=0") as Response).status).toBe(400);
    expect((await get(routes, "/api/library?limit=201") as Response).status).toBe(400);
    expect((await get(routes, "/api/library?limit=many") as Response).status).toBe(400);
});

test("the page filter reads only that page and unknown pages are 404", async () => {
    const routes = await routesFor([alpha, beta]);
    const answer = await (await get(routes, "/api/library?page=acme.shelf/beta") as Response).json() as {
        items: { pageId: string }[];
        total: number;
    };
    expect(answer.items.map((entry) => entry.pageId)).toEqual(["beta"]);
    expect(answer.total).toBe(1);
    expect((await get(routes, "/api/library?page=acme.shelf/gamma") as Response).status).toBe(404);
    expect((await get(routes, "/api/library?page=acme.shelf") as Response).status).toBe(404);
});

test("the library answers GET only and has no side effects on the page", async () => {
    const routes = await routesFor([alpha]);
    expect((await get(routes, "/api/library", "POST") as Response).status).toBe(405);
});

test("a page that throws, one that times out, one with a bad shape and one with non-JSON are listed as failed", async () => {
    const logged: string[] = [];
    const routes = await routesFor([
        alpha,
        { id: "throws", place: "library", library: { items: "items" }, handler: "throw new Error(\"boom\");" },
        { id: "slow", place: "library", library: { items: "items" }, handler: "await new Promise(() => {});" },
        { id: "shape", place: "library", library: { items: "items" }, handler: "return Response.json({ rows: [] });" },
        { id: "text", place: "library", library: { items: "items" }, handler: "return new Response(\"not json\");" },
    ], (message) => logged.push(message));
    const answer = await (await get(routes, "/api/library?limit=10") as Response).json() as {
        items: { pageId: string }[];
        total: number;
        failed: { extensionId: string; pageId: string }[];
    };
    expect(answer.failed.map((entry) => entry.pageId).sort()).toEqual(["shape", "slow", "text", "throws"]);
    expect(answer.items.map((entry) => entry.pageId)).toEqual(["alpha", "alpha"]);
    expect(answer.total).toBe(2);
    expect(logged.some((line) => line.startsWith("acme.shelf/throws: boom"))).toBe(true);
    expect(logged.some((line) => line.startsWith("acme.shelf/slow: library route did not answer within 1000 ms"))).toBe(true);
});

test("a page whose route returns nothing is listed as failed", async () => {
    const routes = await routesFor([{ id: "empty", place: "library", library: { items: "items" }, handler: "" }]);
    const answer = await (await get(routes, "/api/library") as Response).json() as { items: unknown[]; failed: unknown[] };
    expect(answer.items).toEqual([]);
    expect(answer.failed).toEqual([{ extensionId: "acme.shelf", pageId: "empty" }]);
});

test("items that fail validation are dropped and the rest of the page still lists", async () => {
    const long = "x".repeat(300);
    const routes = await routesFor([{
        id: "messy",
        place: "library",
        library: { items: "items" },
        handler: itemsHandler([
            item("kept", "2026-12-20T10:00:00.000Z", { excerpt: "y".repeat(400) }),
            item("", "2026-12-20T10:00:00.000Z"),
            item("bad-date", "not a date"),
            item("too-many", "2026-12-20T10:00:00.000Z", { query: { a: "1", b: "2", c: "3", d: "4", e: "5", f: "6", g: "7", h: "8", i: "9" } }),
            item("bad-query", "2026-12-20T10:00:00.000Z", { query: { a: 1 } }),
            item("bad-preview", "2026-12-20T10:00:00.000Z", { preview: "../secret" }),
            item("bad-excerpt", "2026-12-20T10:00:00.000Z", { excerpt: 12 }),
            { title: "no id", updatedAt: "2026-12-20T10:00:00.000Z", query: {} },
            item("long-title", "2026-12-19T10:00:00.000Z", { title: `  ${long}  ` }),
            item("blank", "2026-12-18T10:00:00.000Z", { title: "   " }),
        ]),
    }]);
    const answer = await (await get(routes, "/api/library?limit=50") as Response).json() as {
        items: { id: string; title: string; excerpt?: string }[];
        total: number;
    };
    expect(answer.items.map((entry) => entry.id)).toEqual(["kept", "long-title", "blank"]);
    expect(answer.items[0]?.excerpt).toHaveLength(300);
    expect(answer.items[1]?.title).toHaveLength(200);
    expect(answer.items[2]?.title).toBe("Untitled");
    expect(answer.total).toBe(10);
});

test("preview paths must stay on the page and may carry a query string", async () => {
    const routes = await routesFor([{
        id: "previews",
        place: "library",
        library: { items: "items" },
        handler: itemsHandler([
            item("relative", "2026-12-20T10:00:00.000Z", { preview: "preview?id=relative" }),
            item("absolute", "2026-12-20T10:00:00.000Z", { preview: "/preview" }),
            item("climb", "2026-12-20T10:00:00.000Z", { preview: "../preview" }),
            item("climb-query", "2026-12-20T10:00:00.000Z", { preview: "preview?next=../x" }),
            item("scheme", "2026-12-20T10:00:00.000Z", { preview: "http://example.com/a.png" }),
            item("long", "2026-12-20T10:00:00.000Z", { preview: `p${"a".repeat(300)}` }),
        ]),
    }]);
    const answer = await (await get(routes, "/api/library?limit=50") as Response).json() as {
        items: { id: string; previewPath?: string }[];
    };
    expect(answer.items.map((entry) => entry.id)).toEqual(["relative", "climb-query"]);
    expect(answer.items[0]?.previewPath).toBe("/x/acme.shelf/previews/api/preview?id=relative");
});

const starrable: PageSpec = {
    id: "starrable",
    place: "library",
    library: { items: "items", star: "star", delete: "delete" },
    handler: `
        if (new URL(request.url).searchParams.get("starred") === "1") {
            return Response.json({ items: [${JSON.stringify(item("s-only", "2026-12-20T10:00:00.000Z", { starred: true }))}], total: 1 });
        }
        return Response.json({ items: [
            ${JSON.stringify(item("s-only", "2026-12-20T10:00:00.000Z", { starred: true }))},
            ${JSON.stringify(item("s-plain", "2026-12-19T10:00:00.000Z", { starred: false }))},
        ], total: 2 });
    `,
};

test("starred=1 reads only the pages that declare star, and passes starred=1 to their items route", async () => {
    const routes = await routesFor([alpha, starrable]);
    const answer = await (await get(routes, "/api/library?limit=10&starred=1") as Response).json() as {
        items: { pageId: string; id: string; starred?: boolean }[];
        total: number;
        failed: unknown[];
    };
    expect(answer.items.map((entry) => [entry.pageId, entry.id, entry.starred])).toEqual([["starrable", "s-only", true]]);
    expect(answer.total).toBe(1);
    expect(answer.failed).toEqual([]);
});

test("starred=1 drops items the page returned unstarred and leaves total as the page reported it", async () => {
    const routes = await routesFor([{
        id: "ignores",
        place: "library",
        library: { items: "items", star: "star" },
        handler: `return Response.json({ items: [
            ${JSON.stringify(item("yes", "2026-12-20T10:00:00.000Z", { starred: true }))},
            ${JSON.stringify(item("no", "2026-12-19T10:00:00.000Z", { starred: false }))},
            ${JSON.stringify(item("unset", "2026-12-18T10:00:00.000Z"))},
        ], total: 3 });`,
    }]);
    const answer = await (await get(routes, "/api/library?limit=10&starred=1") as Response).json() as {
        items: { id: string }[];
        total: number;
    };
    expect(answer.items.map((entry) => entry.id)).toEqual(["yes"]);
    expect(answer.total).toBe(3);
});

test("starred=1 with a page that does not declare star is unknown", async () => {
    const routes = await routesFor([alpha, starrable]);
    expect((await get(routes, "/api/library?page=acme.shelf/alpha&starred=1") as Response).status).toBe(404);
    expect((await get(routes, "/api/library?page=acme.shelf/starrable&starred=1") as Response).status).toBe(200);
});

test("an item whose starred is not a boolean is dropped", async () => {
    const routes = await routesFor([{
        id: "flags",
        place: "library",
        library: { items: "items", star: "star" },
        handler: itemsHandler([item("ok", "2026-12-20T10:00:00.000Z", { starred: true }), item("bad", "2026-12-20T10:00:00.000Z", { starred: "yes" })]),
    }]);
    const answer = await (await get(routes, "/api/library?limit=5") as Response).json() as { items: { id: string }[] };
    expect(answer.items.map((entry) => entry.id)).toEqual(["ok"]);
});

function actionPost(body: unknown, headers: Record<string, string> = {}): Request {
    return new Request("http://localhost/api/library/action", {
        method: "POST",
        headers: { "content-type": "application/json", origin: "http://localhost", ...headers },
        body: typeof body === "string" ? body : JSON.stringify(body),
    });
}

// The page's action handlers record what they received in a log the test reads back.
function recordingPage(id: string, handlers: string): PageSpec {
    return {
        id,
        place: "library",
        library: { items: "items", delete: "delete", star: "star" },
        handler: `return Response.json({ items: [], total: 0 });`,
        extra: `
        page.route("delete", async (request) => {
            globalThis.libraryCalls = [...(globalThis.libraryCalls ?? []), { route: "delete", method: request.method, origin: request.headers.get("origin"), body: await request.json() }];
            ${handlers.includes("fail") ? "return new Response('no', { status: 500 });" : "return Response.json({ ok: true });"}
        });
        page.route("star", async (request) => {
            globalThis.libraryCalls = [...(globalThis.libraryCalls ?? []), { route: "star", method: request.method, origin: request.headers.get("origin"), body: await request.json() }];
            return Response.json({ ok: true });
        });
        `,
    };
}

test("delete, star and unstar reach the declared page routes with the right body", async () => {
    (globalThis as { libraryCalls?: unknown[] }).libraryCalls = [];
    const routes = await routesFor([recordingPage("shelf", "ok")]);
    expect((await get(routes, "/api/library/action", "GET") as Response).status).toBe(405);
    const deleted = await dispatchPageServerRoute(routes, actionPost({ page: "acme.shelf/shelf", id: "a", action: "delete" }));
    expect(deleted.status).toBe(200);
    expect(await deleted.json()).toEqual({ ok: true });
    await dispatchPageServerRoute(routes, actionPost({ page: "acme.shelf/shelf", id: "a", action: "star" }));
    await dispatchPageServerRoute(routes, actionPost({ page: "acme.shelf/shelf", id: "a", action: "unstar" }));
    const calls = (globalThis as { libraryCalls?: { route: string; method: string; origin: string | null; body: unknown }[] }).libraryCalls ?? [];
    expect(calls).toEqual([
        { route: "delete", method: "POST", origin: "http://localhost", body: { id: "a" } },
        { route: "star", method: "POST", origin: "http://localhost", body: { id: "a", starred: true } },
        { route: "star", method: "POST", origin: "http://localhost", body: { id: "a", starred: false } },
    ]);
});

test("an action on an unknown page, an undeclared action or a page without that route is 404", async () => {
    const routes = await routesFor([alpha, recordingPage("shelf", "ok")]);
    expect((await dispatchPageServerRoute(routes, actionPost({ page: "acme.shelf/gone", id: "a", action: "delete" }))).status).toBe(404);
    expect((await dispatchPageServerRoute(routes, actionPost({ page: "acme.shelf/alpha", id: "a", action: "delete" }))).status).toBe(404);
    expect((await dispatchPageServerRoute(routes, actionPost({ page: "acme.shelf/alpha", id: "a", action: "star" }))).status).toBe(404);
});

test("a bad action body is 400", async () => {
    const routes = await routesFor([recordingPage("shelf", "ok")]);
    const bodies = [
        "not json",
        { page: "acme.shelf/shelf", id: "", action: "delete" },
        { page: "acme.shelf/shelf", id: "a", action: "archive" },
        { page: "no-slash", id: "a", action: "delete" },
        { page: "acme.shelf/shelf", id: "x".repeat(201), action: "delete" },
        null,
    ];
    for (const body of bodies) {
        expect((await dispatchPageServerRoute(routes, actionPost(body))).status).toBe(400);
    }
});

test("a cross-origin action is 403", async () => {
    const routes = await routesFor([recordingPage("shelf", "ok")]);
    const response = await dispatchPageServerRoute(routes, actionPost(
        { page: "acme.shelf/shelf", id: "a", action: "delete" },
        { origin: "http://evil.example" },
    ));
    expect(response.status).toBe(403);
});

test("a page route that answers non-2xx, throws or times out is 502", async () => {
    const logged: string[] = [];
    const routes = await routesFor([
        { id: "refuses", place: "library", library: { items: "items", delete: "delete" }, extra: `page.route("delete", () => new Response("no", { status: 500 }));` },
        { id: "throws", place: "library", library: { items: "items", delete: "delete" }, extra: `page.route("delete", () => { throw new Error("boom"); });` },
    ], (message) => logged.push(message));
    for (const id of ["refuses", "throws"]) {
        const response = await dispatchPageServerRoute(routes, actionPost({ page: `acme.shelf/${id}`, id: "a", action: "delete" }));
        expect(response.status).toBe(502);
        expect(await response.json()).toEqual({ error: "library action failed" });
    }
    expect(logged.some((line) => line.startsWith("acme.shelf/throws: boom"))).toBe(true);
});

test("an action whose page route is slower than the timeout is 504 with an unknown outcome", async () => {
    const logged: string[] = [];
    const routes = await routesFor([
        { id: "stalls", place: "library", library: { items: "items", delete: "delete" }, extra: `page.route("delete", () => new Promise(() => {}));` },
        {
            id: "finishes-late",
            place: "library",
            library: { items: "items", delete: "delete" },
            extra: `page.route("delete", async () => {
                await new Promise((resolve) => setTimeout(resolve, 1_100));
                globalThis.lateDeleteFinished = true;
                return Response.json({ ok: true });
            });`,
        },
    ], (message) => logged.push(message));
    for (const id of ["stalls", "finishes-late"]) {
        const response = await dispatchPageServerRoute(routes, actionPost({ page: `acme.shelf/${id}`, id: "a", action: "delete" }));
        expect(response.status).toBe(504);
        expect(await response.json()).toEqual({ error: "library action timed out; its outcome is unknown" });
    }
    expect(logged.some((line) => line.startsWith("acme.shelf/stalls: library route did not answer within 1000 ms"))).toBe(true);
    await new Promise((resolve) => setTimeout(resolve, 1_200));
    expect((globalThis as { lateDeleteFinished?: boolean }).lateDeleteFinished).toBe(true);
}, 10_000);
