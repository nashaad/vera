import { expect, test } from "bun:test";

import {
    libraryItemAction,
    parseExtensionPages,
    parseLibraryActionRequest,
    parseLibraryRequest,
    readLibraryItems,
} from "../../clients/desktop/src/page-server-requests.ts";

const page = { label: "Shelf", href: "/x/acme.shelf/alpha", extensionId: "acme.shelf", pageId: "alpha" };
const library = { items: "items", new: { label: "Drawing", query: { new: "1" } } };

test("the desktop keeps a library page's place and library declaration", () => {
    const [entry] = parseExtensionPages([{ ...page, place: "library", library }]) ?? [];
    expect(entry).toMatchObject({ path: "/x/acme.shelf/alpha", place: "library", library });
    expect(parseExtensionPages([{ ...page, place: "library" }])?.[0]).not.toHaveProperty("library");
});

test("the desktop refuses a library declaration that names no library place", () => {
    expect(parseExtensionPages([{ ...page, library }])).toBeUndefined();
    expect(parseExtensionPages([{ ...page, place: "sidebar", library }])).toBeUndefined();
});

test("the desktop refuses malformed library declarations", () => {
    const bad = [
        { items: "../secret" },
        { items: 3 },
        { new: { label: "" } },
        { new: { label: "x".repeat(41) } },
        { new: { label: "Drawing", query: { n: 1 } } },
        { new: { label: "Drawing", query: Object.fromEntries(Array.from({ length: 9 }, (_, index) => [`k${index}`, "v"])) } },
        { new: { label: "Drawing" } },
        "library-items",
    ];
    for (const value of bad) {
        expect(parseExtensionPages([{ ...page, place: "library", library: value }])).toBeUndefined();
    }
});

test("a library request is a whole number from 1 to 200 with an optional page key", () => {
    expect(parseLibraryRequest({ limit: 48 })).toEqual({ limit: 48 });
    expect(parseLibraryRequest({ limit: 200, page: "acme.shelf/alpha" })).toEqual({ limit: 200, page: "acme.shelf/alpha" });
    expect(parseLibraryRequest({ limit: 0 })).toBeUndefined();
    expect(parseLibraryRequest({ limit: 201 })).toBeUndefined();
    expect(parseLibraryRequest({ limit: 1.5 })).toBeUndefined();
    expect(parseLibraryRequest({ limit: 10, page: "no-slash" })).toBeUndefined();
    expect(parseLibraryRequest(null)).toBeUndefined();
});

function answerServer(body: unknown, status = 200): ReturnType<typeof Bun.serve> {
    return Bun.serve({
        hostname: "127.0.0.1",
        port: 0,
        fetch: (request) => new URL(request.url).pathname === "/api/library"
            ? Response.json(body, { status })
            : new Response("missing", { status: 404 }),
    });
}

const goodItem = {
    extensionId: "acme.shelf",
    pageId: "alpha",
    id: "a",
    title: "A",
    updatedAt: "2026-12-21T10:00:00.000Z",
    query: { board: "a" },
    previewPath: "/x/acme.shelf/alpha/api/preview?id=a",
    excerpt: "First words",
};

// Reads a one-item answer through the decoder and returns the item list, or undefined when it is refused.
async function answerItems(item: Record<string, unknown>): Promise<unknown> {
    const server = answerServer({ items: [item], total: 1, failed: [] });
    try {
        const result = await readLibraryItems(`http://127.0.0.1:${server.port}/`, { limit: 48 });
        return result.ok ? result.items : undefined;
    } finally {
        await server.stop(true);
    }
}

test("the desktop reads a good library answer and keeps the page server base", async () => {
    const server = answerServer({ items: [goodItem], total: 1, failed: [{ extensionId: "acme.shelf", pageId: "beta" }] });
    try {
        const base = `http://127.0.0.1:${server.port}/`;
        expect(await readLibraryItems(base, { limit: 48 })).toEqual({
            ok: true,
            url: base,
            items: [goodItem],
            total: 1,
            failed: [{ extensionId: "acme.shelf", pageId: "beta" }],
        });
    } finally {
        await server.stop(true);
    }
});

test("the desktop drops a library item whose preview path leaves the page and keeps the rest", async () => {
    const server = answerServer({
        items: [{ ...goodItem, previewPath: "/x/acme.shelf/alpha/api/../../secret" }, { ...goodItem, id: "b" }],
        total: 2,
        failed: [],
    });
    try {
        const result = await readLibraryItems(`http://127.0.0.1:${server.port}/`, { limit: 48 });
        expect(result).toEqual({ ok: true, url: `http://127.0.0.1:${server.port}/`, items: [{ ...goodItem, id: "b" }], total: 2, failed: [] });
    } finally {
        await server.stop(true);
    }
});

test("the desktop drops a malformed item or failed entry and keeps the rest", async () => {
    const server = answerServer({ items: [{ ...goodItem, extensionId: "bad id" }], total: 1, failed: [] });
    try {
        expect((await readLibraryItems(`http://127.0.0.1:${server.port}/`, { limit: 48 })).ok).toBe(true);
        expect(await readLibraryItems(`http://127.0.0.1:${server.port}/`, { limit: 48 })).toMatchObject({ ok: true, items: [] });
    } finally {
        await server.stop(true);
    }
    const second = answerServer({ items: [], total: 0, failed: [{ extensionId: "acme.shelf", pageId: "Bad Page" }] });
    try {
        expect(await readLibraryItems(`http://127.0.0.1:${second.port}/`, { limit: 48 })).toMatchObject({ ok: true, failed: [] });
    } finally {
        await second.stop(true);
    }
});

test("a failed library request reports its status", async () => {
    const server = answerServer({ error: "unknown page" }, 404);
    try {
        expect(await readLibraryItems(`http://127.0.0.1:${server.port}/`, { limit: 48, page: "acme.shelf/gone" }))
            .toEqual({ ok: false, reason: "The library request failed with status 404." });
    } finally {
        await server.stop(true);
    }
});

test("the desktop keeps a library page's delete and star routes", () => {
    const declared = { items: "items", delete: "delete", star: "star" };
    const [entry] = parseExtensionPages([{ ...page, place: "library", library: declared }]) ?? [];
    expect(entry?.library).toEqual(declared);
    expect(parseExtensionPages([{ ...page, place: "library", library: { items: "items", star: "../x" } }])).toBeUndefined();
});

test("a library item carries starred only when it is a boolean", async () => {
    const starred = { ...goodItem, starred: true };
    expect(await answerItems(starred)).toEqual([starred]);
    expect(await answerItems({ ...goodItem, starred: "yes" })).toEqual([]);
});

test("a starred library request is sent as starred=1 to the page server", async () => {
    let seen = "";
    const server = Bun.serve({
        hostname: "127.0.0.1",
        port: 0,
        fetch: (request) => {
            seen = new URL(request.url).search;
            return Response.json({ items: [], total: 0, failed: [] });
        },
    });
    try {
        await readLibraryItems(`http://127.0.0.1:${server.port}/`, { limit: 48, starred: true });
        expect(seen).toContain("starred=1");
    } finally {
        await server.stop(true);
    }
});

test("parseLibraryRequest keeps starred only when it is a boolean", () => {
    expect(parseLibraryRequest({ limit: 5, starred: true })).toEqual({ limit: 5, starred: true });
    expect(parseLibraryRequest({ limit: 5, starred: "1" })).toBeUndefined();
});

test("parseLibraryActionRequest accepts delete, star and unstar on a page key and id", () => {
    expect(parseLibraryActionRequest({ page: "acme.shelf/alpha", id: "a", action: "star" }))
        .toEqual({ page: "acme.shelf/alpha", id: "a", action: "star" });
    expect(parseLibraryActionRequest({ page: "acme.shelf/alpha", id: "a", action: "delete" })).toBeDefined();
    expect(parseLibraryActionRequest({ page: "acme.shelf/alpha", id: "a", action: "archive" })).toBeUndefined();
    expect(parseLibraryActionRequest({ page: "no-slash", id: "a", action: "star" })).toBeUndefined();
    expect(parseLibraryActionRequest({ page: "acme.shelf/alpha", id: "", action: "star" })).toBeUndefined();
    expect(parseLibraryActionRequest(null)).toBeUndefined();
});

test("libraryItemAction posts the request with the page server origin", async () => {
    let origin = null as string | null;
    let body = null as unknown;
    const server = Bun.serve({
        hostname: "127.0.0.1",
        port: 0,
        fetch: async (request) => {
            origin = request.headers.get("origin");
            body = await request.json();
            return new URL(request.url).pathname === "/api/library/action"
                ? Response.json({ ok: true })
                : new Response("missing", { status: 404 });
        },
    });
    try {
        const base = `http://127.0.0.1:${server.port}/`;
        const request = { page: "acme.shelf/alpha", id: "a", action: "unstar" as const };
        expect(await libraryItemAction(base, request)).toEqual({ ok: true });
        expect(origin).toBe(`http://127.0.0.1:${server.port}`);
        expect(body).toEqual(request);
    } finally {
        await server.stop(true);
    }
});

test("libraryItemAction reports a refused action with its status", async () => {
    const server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => Response.json({ error: "x" }, { status: 502 }) });
    try {
        const base = `http://127.0.0.1:${server.port}/`;
        expect(await libraryItemAction(base, { page: "acme.shelf/alpha", id: "a", action: "delete" }))
            .toEqual({ ok: false, reason: "The library action failed with status 502." });
    } finally {
        await server.stop(true);
    }
});
