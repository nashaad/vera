import { afterEach, describe, expect, test } from "bun:test";

import { collectLibraryItems } from "../../src/page-server/library-items.ts";
import {
    parseLibraryActionRequest,
    parseLibraryAnswer,
    parseLibraryRequest,
    readLibraryPreview,
} from "../../clients/desktop/src/page-server-requests.ts";

const LONGEST_EXTENSION_ID = "a".repeat(256);
const LONGEST_PAGE_ID = "p".repeat(32);
const LONGEST_ROUTE = "r".repeat(300);
const SVG_TYPE = "image/svg+xml";
const PREVIEW_CAP = 100_000;

const goodItem = {
    extensionId: "acme.shelf",
    pageId: "alpha",
    id: "note-1",
    title: "Crow",
    updatedAt: "2026-12-01T10:00:00.000Z",
    query: { note: "crow" },
};

const servers: { stop(): void }[] = [];

afterEach(() => {
    for (const server of servers.splice(0)) server.stop();
});

function serve(handler: (request: Request) => Response | Promise<Response>): string {
    const server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: handler });
    servers.push(server);
    return `http://127.0.0.1:${server.port}/`;
}

describe("parseLibraryAnswer", () => {
    test("@core keeps the good items when one item is bad", () => {
        const answer = parseLibraryAnswer(
            { items: [goodItem, { ...goodItem, id: "" }, { ...goodItem, id: "note-2" }], total: 3, failed: [] },
            "http://127.0.0.1:1/",
        );
        expect(answer?.items.map((item) => item.id)).toEqual(["note-1", "note-2"]);
        expect(answer?.total).toBe(3);
    });

    test("@core drops an item whose preview path leaves the page and keeps the rest", () => {
        const answer = parseLibraryAnswer(
            {
                items: [
                    { ...goodItem, previewPath: "/x/acme.shelf/alpha/api/../../secret" },
                    { ...goodItem, id: "note-2", previewPath: "/x/acme.shelf/alpha/api/preview" },
                ],
                total: 2,
                failed: [],
            },
            "http://127.0.0.1:1/",
        );
        expect(answer?.items.map((item) => item.id)).toEqual(["note-2"]);
    });

    test("@core refuses a wrong outer shape", () => {
        const base = "http://127.0.0.1:1/";
        expect(parseLibraryAnswer({ items: "none", total: 0, failed: [] }, base)).toBeUndefined();
        expect(parseLibraryAnswer({ items: [], total: "1", failed: [] }, base)).toBeUndefined();
        expect(parseLibraryAnswer({ items: [], total: -1, failed: [] }, base)).toBeUndefined();
        expect(parseLibraryAnswer({ items: [], total: 0, failed: {} }, base)).toBeUndefined();
        expect(parseLibraryAnswer(null, base)).toBeUndefined();
    });

    test("@core accepts a preview path at the longest legal length", () => {
        const previewPath = `/x/${LONGEST_EXTENSION_ID}/${LONGEST_PAGE_ID}/api/${LONGEST_ROUTE}`;
        const item = { ...goodItem, extensionId: LONGEST_EXTENSION_ID, pageId: LONGEST_PAGE_ID, previewPath };
        const answer = parseLibraryAnswer({ items: [item], total: 1, failed: [] }, "http://127.0.0.1:1/");
        expect(answer?.items[0]?.previewPath).toBe(previewPath);
    });

    test("@core refuses a preview path one character past the longest legal length", () => {
        const previewPath = `/x/${LONGEST_EXTENSION_ID}/${LONGEST_PAGE_ID}/api/${LONGEST_ROUTE}x`;
        const item = { ...goodItem, extensionId: LONGEST_EXTENSION_ID, pageId: LONGEST_PAGE_ID, previewPath };
        const answer = parseLibraryAnswer({ items: [item], total: 1, failed: [] }, "http://127.0.0.1:1/");
        expect(answer?.items).toEqual([]);
    });

    test("@core round-trips an aggregator answer with a 300-char preview route", async () => {
        const source = {
            extensionId: "acme.shelf",
            pageId: "alpha",
            route: "items",
            handler: () => Response.json({ items: [{ ...goodItem, preview: LONGEST_ROUTE }], total: 1 }),
        };
        const answer = await collectLibraryItems([source], 48, () => {});
        const parsed = parseLibraryAnswer(answer, "http://127.0.0.1:1/");
        expect(parsed?.items).toHaveLength(1);
        expect(parsed?.items[0]?.previewPath).toBe(`/x/acme.shelf/alpha/api/${LONGEST_ROUTE}`);
    });
});

describe("parseLibraryRequest and parseLibraryActionRequest", () => {
    test("@core accepts a whole-number limit with an optional page and starred flag", () => {
        expect(parseLibraryRequest({ limit: 48 })).toEqual({ limit: 48 });
        expect(parseLibraryRequest({ limit: 200, page: "acme.shelf/alpha", starred: true })).toEqual({
            limit: 200,
            page: "acme.shelf/alpha",
            starred: true,
        });
    });

    test("@core refuses a bad limit, page or starred flag", () => {
        expect(parseLibraryRequest({ limit: 0 })).toBeUndefined();
        expect(parseLibraryRequest({ limit: 201 })).toBeUndefined();
        expect(parseLibraryRequest({ limit: 1.5 })).toBeUndefined();
        expect(parseLibraryRequest({ limit: 10, page: "no-slash" })).toBeUndefined();
        expect(parseLibraryRequest({ limit: 10, starred: "yes" })).toBeUndefined();
        expect(parseLibraryRequest(null)).toBeUndefined();
    });

    test("@core accepts a complete action request", () => {
        expect(parseLibraryActionRequest({ page: "acme.shelf/alpha", id: "note-1", action: "star" })).toEqual({
            page: "acme.shelf/alpha",
            id: "note-1",
            action: "star",
        });
        expect(parseLibraryActionRequest({ page: "acme.shelf/alpha", id: "note-1", action: "delete" })).toBeDefined();
        expect(parseLibraryActionRequest({ page: "acme.shelf/alpha", id: "note-1", action: "unstar" })).toBeDefined();
    });

    test("@core refuses a malformed action request", () => {
        expect(parseLibraryActionRequest({ page: "acme.shelf/alpha", id: "", action: "star" })).toBeUndefined();
        expect(parseLibraryActionRequest({ page: "acme.shelf/alpha", id: "note-1", action: "rename" })).toBeUndefined();
        expect(parseLibraryActionRequest({ page: "no-slash", id: "note-1", action: "star" })).toBeUndefined();
        expect(parseLibraryActionRequest({ page: "acme.shelf/alpha", id: "x".repeat(201), action: "star" })).toBeUndefined();
        expect(parseLibraryActionRequest("star")).toBeUndefined();
    });
});

describe("readLibraryPreview", () => {
    test("@core returns the SVG text from the page's own API route", async () => {
        const base = serve(() => new Response("<svg></svg>", { headers: { "content-type": SVG_TYPE } }));
        expect(await readLibraryPreview(base, "/x/acme.shelf/alpha/api/preview?id=a")).toBe("<svg></svg>");
    });

    test("@core refuses a path outside /x/<ext>/<page>/api/ before any fetch", async () => {
        let fetched = 0;
        const base = serve(() => {
            fetched += 1;
            return new Response("<svg></svg>", { headers: { "content-type": SVG_TYPE } });
        });
        for (const path of ["/api/library", "/x/a/b/other", "/x/acme.shelf/alpha/api/..", "/x/acme.shelf/alpha/api/../secret", "..", 42, undefined]) {
            expect(await readLibraryPreview(base, path)).toBeUndefined();
        }
        expect(fetched).toBe(0);
    });

    test("@core refuses a wrong content type", async () => {
        const base = serve(() => new Response("<svg></svg>", { headers: { "content-type": "text/html" } }));
        expect(await readLibraryPreview(base, "/x/acme.shelf/alpha/api/preview")).toBeUndefined();
    });

    test("@core refuses a body whose content-length is over the cap", async () => {
        const base = serve(() => new Response("s".repeat(PREVIEW_CAP + 1), { headers: { "content-type": SVG_TYPE, "content-length": String(PREVIEW_CAP + 1) } }));
        expect(await readLibraryPreview(base, "/x/acme.shelf/alpha/api/preview")).toBeUndefined();
    });

    test("@core refuses a streamed body that passes the cap without a content-length", async () => {
        const chunk = new TextEncoder().encode("s".repeat(40_000));
        const stream = new ReadableStream<Uint8Array>({
            pull(controller) {
                controller.enqueue(chunk);
            },
        });
        const base = serve(() => new Response(stream, { headers: { "content-type": SVG_TYPE } }));
        expect(await readLibraryPreview(base, "/x/acme.shelf/alpha/api/preview")).toBeUndefined();
    });

    test("@core stops reading a streamed body once it passes the cap", async () => {
        let pulls = 0;
        const chunk = new TextEncoder().encode("s".repeat(40_000));
        const stream = new ReadableStream<Uint8Array>({
            pull(controller) {
                pulls += 1;
                if (pulls > 1_000) controller.close();
                else controller.enqueue(chunk);
            },
        });
        const base = serve(() => new Response(stream, { headers: { "content-type": SVG_TYPE } }));
        expect(await readLibraryPreview(base, "/x/acme.shelf/alpha/api/preview")).toBeUndefined();
        expect(pulls).toBeLessThan(1_000);
    });
});
