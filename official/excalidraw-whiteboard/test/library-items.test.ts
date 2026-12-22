import { afterAll, describe, expect, test } from "bun:test";
import { boardRoutes } from "../routes";
import { localBoardService } from "../service";
import type { BoardService } from "../service";
import { openBoardStore } from "../store";
import type { Op } from "../core/types";
import { removeScratchFiles, scratchPath } from "./scratch";

afterAll(removeScratchFiles);

const BASE = "http://127.0.0.1/api";
const BOX: Op = { op: "add", element: { type: "box", x: 0, y: 0, text: "Sketch" } };

function openService(name: string): { service: BoardService; close(): void } {
    const path = scratchPath(name);
    const store = openBoardStore(path);
    const service = localBoardService(store, path);
    return {
        service,
        close() {
            service.close();
            store.close();
        },
    };
}

function libraryRoute(service: BoardService) {
    const routes = boardRoutes(service, { authorFor: () => "person" });
    return routes["library-items"]!;
}

async function libraryPage(service: BoardService, query = ""): Promise<{ status: number; body: { items: Array<Record<string, unknown>>; total: number } }> {
    const response = await libraryRoute(service)(new Request(`${BASE}/library-items${query}`), new URL(`${BASE}/library-items${query}`));
    return { status: response.status, body: (await response.json()) as { items: Array<Record<string, unknown>>; total: number } };
}

// Board timestamps are whole milliseconds, so creates are spaced to keep the newest-first order exact.
async function createInOrder(service: BoardService, titles: string[]): Promise<string[]> {
    const ids: string[] = [];
    for (const title of titles) {
        ids.push(await service.create(title, "person"));
        await Bun.sleep(3);
    }
    return ids;
}

describe("library-items route", () => {
    test("each item carries id, title, updatedAt, query and preview, and the answer carries total", async () => {
        const { service, close } = openService("library-shape");
        const [id] = await createInOrder(service, ["Sketch"]);
        await service.patch(id, { baseRev: 1, author: "person", ops: [BOX], key: crypto.randomUUID() });
        const { status, body } = await libraryPage(service);
        expect(status).toBe(200);
        expect(Object.keys(body).sort()).toEqual(["items", "total"]);
        expect(body.total).toBe(1);
        expect(Object.keys(body.items[0]).sort()).toEqual(["id", "preview", "query", "starred", "title", "updatedAt"]);
        expect(body.items[0]).toEqual({
            id,
            title: "Sketch",
            updatedAt: expect.any(String),
            query: { board: id },
            preview: `preview?id=${id}&rev=2`,
            starred: false,
        });
        close();
    });

    test("a drawing with no shapes has no preview", async () => {
        const { service, close } = openService("library-blank");
        await service.create("Empty", "person");
        const { body } = await libraryPage(service);
        expect(body.items[0]).not.toHaveProperty("preview");
        close();
    });

    test("items are newest first", async () => {
        const { service, close } = openService("library-order");
        const [first, second, third] = await createInOrder(service, ["First", "Second", "Third"]);
        const { body } = await libraryPage(service);
        expect(body.items.map((item) => item.id)).toEqual([third, second, first]);
        close();
    });

    test("the limit defaults to 48, is clamped to 1..200, and a non-number gets the default", async () => {
        const { service, close } = openService("library-limit");
        await createInOrder(service, Array.from({ length: 201 }, (_, index) => `Drawing ${index}`));
        const count = async (query: string) => (await libraryPage(service, query)).body.items.length;

        expect(await count("")).toBe(48);
        expect(await count("?limit=abc")).toBe(48);
        expect(await count("?limit=")).toBe(48);
        expect(await count("?limit=0")).toBe(1);
        expect(await count("?limit=-7")).toBe(1);
        expect(await count("?limit=1")).toBe(1);
        expect(await count("?limit=500")).toBe(200);
        const capped = await libraryPage(service, "?limit=500");
        expect(capped.body.total).toBe(201);
        close();
    });

    test("a drawing with no title shows as Untitled drawing", async () => {
        const { service, close } = openService("library-untitled");
        const [empty, spaces] = [await service.create("", "person"), await service.create("   ", "person")];
        const { body } = await libraryPage(service);
        const titles = Object.fromEntries(body.items.map((item) => [item.id, item.title]));
        expect(titles[empty]).toBe("Untitled drawing");
        expect(titles[spaces]).toBe("Untitled drawing");
        close();
    });

    test("updatedAt is an ISO 8601 string of the board's last change", async () => {
        const { service, close } = openService("library-date");
        const before = Date.now();
        const id = await service.create("Dated", "person");
        const { body } = await libraryPage(service);
        const updatedAt = String(body.items[0].updatedAt);
        expect(updatedAt).toBe(new Date(updatedAt).toISOString());
        expect(Date.parse(updatedAt)).toBeGreaterThanOrEqual(before);
        expect(body.items[0].id).toBe(id);
        close();
    });

    test("preview changes when the drawing is saved again", async () => {
        const { service, close } = openService("library-preview");
        const id = await service.create("Sketch", "person");
        await service.patch(id, { baseRev: 1, author: "person", ops: [BOX], key: crypto.randomUUID() });
        const before = String((await libraryPage(service)).body.items[0].preview);
        await service.patch(id, { baseRev: 2, author: "person", ops: [{ op: "add", element: { type: "box", x: 200, y: 0, text: "More" } }], key: crypto.randomUUID() });
        const after = String((await libraryPage(service)).body.items[0].preview);
        expect(before).toBe(`preview?id=${id}&rev=2`);
        expect(after).toBe(`preview?id=${id}&rev=3`);
        expect(after).not.toBe(before);
        close();
    });

    test("starred=1 lists only starred drawings and their total", async () => {
        const { service, close } = openService("library-starred");
        const [first, second, third] = await createInOrder(service, ["First", "Second", "Third"]);
        await service.setStarred(first, true);
        await service.setStarred(third, true);
        const everything = await libraryPage(service);
        expect(everything.body.items.map((item) => [item.id, item.starred])).toEqual([
            [third, true],
            [second, false],
            [first, true],
        ]);
        const starred = await libraryPage(service, "?starred=1");
        expect(starred.status).toBe(200);
        expect(starred.body.items.map((item) => item.id)).toEqual([third, first]);
        expect(starred.body.total).toBe(2);
        expect((await libraryPage(service, "?starred=0")).body.total).toBe(3);
        close();
    });

    test("only GET is accepted", async () => {
        const { service, close } = openService("library-method");
        const request = new Request(`${BASE}/library-items`, { method: "POST" });
        const response = await libraryRoute(service)(request, new URL(`${BASE}/library-items`));
        expect(response.status).toBe(405);
        close();
    });
});
