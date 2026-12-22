import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { boardRoutes } from "../routes";
import { localBoardService } from "../service";
import { startStoreServer } from "../share/store-server";
import type { StoreServer } from "../share/store-server";
import { remoteBoardService } from "../share/remote-service";
import { BoardRefusal } from "../core/types";
import type { BoardElement, Op } from "../core/types";
import { openBoardStore } from "../store";
import { removeScratchFiles, scratchPath } from "./scratch";

afterAll(removeScratchFiles);

const BOX: Op = { op: "add", element: { type: "box", x: 0, y: 0, text: "Host" } };
const OUT_DIR = join(import.meta.dir, "../out/share-preview");
const SHARE_PATH = join(OUT_DIR, `preview-${crypto.randomUUID()}.sqlite`);
const PEOPLE = { "key-ana": { name: "Ana", canEdit: true } };

function count(svg: string, pattern: string): number {
    return svg.split(pattern).length - 1;
}

function refusal(run: () => unknown): Promise<string> | string {
    try {
        const result = run();
        return result instanceof Promise ? result.then(() => "no refusal", (error) => codeOf(error)) : "no refusal";
    } catch (error) {
        return codeOf(error);
    }
}

function codeOf(error: unknown): string {
    if (error instanceof BoardRefusal) {
        return error.code;
    }
    throw error;
}

describe("store preview", () => {
    test("a new board previews as empty, and a patch changes the stored preview", () => {
        const store = openBoardStore(scratchPath("preview-patch"));
        const id = store.create("Sketch", "person");
        expect(store.preview(id).svg).toContain("Empty drawing");
        store.patch(id, { baseRev: 1, author: "person", ops: [BOX], key: crypto.randomUUID() });
        const picture = store.preview(id).svg;
        expect(picture).not.toContain("Empty drawing");
        expect(count(picture, "<rect")).toBe(2);
        expect(count(picture, 'fill-opacity="0.35"')).toBe(1);
        store.close();
    });

    test("a save changes the stored preview", () => {
        const store = openBoardStore(scratchPath("preview-save"));
        const id = store.create("Sketch", "person");
        const changed = [{ id: "e1", type: "ellipse", x: 0, y: 0, width: 20, height: 20, isDeleted: false, angle: 0 }] as unknown as BoardElement[];
        store.save(id, { baseRev: 1, author: "person", changed, key: crypto.randomUUID() });
        expect(store.preview(id).svg).toContain("<ellipse");
        store.close();
    });

    test("a missing board is refused as unknown", () => {
        const store = openBoardStore(scratchPath("preview-missing"));
        expect(refusal(() => store.preview("no-such-board").svg)).toBe("unknown_board");
        store.close();
    });

    test("opening a store from before the preview column backfills every board", () => {
        const path = scratchPath("preview-backfill");
        const db = new Database(path, { create: true });
        db.exec(`
CREATE TABLE boards (id TEXT PRIMARY KEY, title TEXT NOT NULL, created_by TEXT NOT NULL, rev INTEGER NOT NULL, elements TEXT NOT NULL, updated_at INTEGER NOT NULL DEFAULT 0, starred INTEGER NOT NULL DEFAULT 0);
CREATE TABLE revisions (board_id TEXT NOT NULL, rev INTEGER NOT NULL, author TEXT NOT NULL, base_rev INTEGER NOT NULL, created_at INTEGER NOT NULL, changes TEXT NOT NULL, PRIMARY KEY (board_id, rev));
`);
        db.query("INSERT INTO boards (id, title, created_by, rev, elements) VALUES ('old-1', 'Old', 'person', 2, ?)").run(
            JSON.stringify([{ id: "a", type: "rectangle", x: 0, y: 0, width: 10, height: 10, isDeleted: false, angle: 0 }]),
        );
        db.close();
        const store = openBoardStore(path);
        expect(count(store.preview("old-1").svg, "<rect")).toBe(1);
        store.close();
    });
});

describe("local preview route", () => {
    test("serves an SVG with the immutable cache header and refuses an unknown board", async () => {
        const path = scratchPath("preview-route");
        const store = openBoardStore(path);
        const service = localBoardService(store, path);
        const routes = boardRoutes(service, { authorFor: () => "Ana" });
        const id = store.create("Sketch", "person");
        const url = new URL(`http://127.0.0.1/api/preview?id=${id}&rev=1`);
        const response = await routes.preview(new Request(url), url);
        expect(response.status).toBe(200);
        expect(response.headers.get("content-type")).toBe("image/svg+xml; charset=utf-8");
        expect(response.headers.get("cache-control")).toBe("private, max-age=31536000, immutable");
        expect(await response.text()).toContain("Empty drawing");

        for (const query of ["", "&rev=0", "&rev=2", "&rev=abc"]) {
            const other = new URL(`http://127.0.0.1/api/preview?id=${id}${query}`);
            const answer = await routes.preview(new Request(other), other);
            expect(answer.headers.get("cache-control"), query).toBe("private, no-cache");
        }

        const missing = new URL("http://127.0.0.1/api/preview?id=no-such-board&rev=1");
        const failed = await routes.preview(new Request(missing), missing);
        expect(failed.status).toBe(409);
        expect(((await failed.json()) as { code: string }).code).toBe("unknown_board");
        service.close();
        store.close();
    });
});

describe("shared preview mirror", () => {
    let server: StoreServer;
    let boardId: string;

    beforeAll(async () => {
        mkdirSync(OUT_DIR, { recursive: true });
        server = startStoreServer({ dataPath: SHARE_PATH, people: PEOPLE, port: 0 });
        const response = await fetch(`${server.url}/v1/boards`, {
            method: "POST",
            headers: { authorization: "Bearer key-ana", "content-type": "application/json" },
            body: JSON.stringify({ as: "person", title: "Shared" }),
        });
        boardId = ((await response.json()) as { id: string }).id;
    });

    afterAll(() => {
        server.stop();
        for (const suffix of ["", "-wal", "-shm"]) {
            rmSync(SHARE_PATH + suffix, { force: true });
        }
    });

    test("the preview route needs a key, returns the SVG with the same headers, and the remote client reads it", async () => {
        const url = `${server.url}/v1/boards/${boardId}/preview`;
        expect((await fetch(url)).status).toBe(401);
        const response = await fetch(`${url}?rev=1`, { headers: { authorization: "Bearer key-ana" } });
        expect(response.status).toBe(200);
        expect(response.headers.get("content-type")).toBe("image/svg+xml; charset=utf-8");
        expect(response.headers.get("cache-control")).toBe("private, max-age=31536000, immutable");
        for (const suffix of ["", "?rev=0"]) {
            const other = await fetch(url + suffix, { headers: { authorization: "Bearer key-ana" } });
            expect(other.headers.get("cache-control"), suffix).toBe("private, no-cache");
        }
        const svg = await response.text();
        expect(svg.startsWith("<svg")).toBe(true);

        const remote = remoteBoardService({ url: server.url, key: "key-ana", as: "person" });
        expect((await remote.preview(boardId, null)).svg).toBe(svg);
        expect((await remote.preview(boardId, 1)).current).toBe(true);
        expect((await remote.preview(boardId, 0)).current).toBe(false);
        remote.close();
    });

    test("star and delete answer 405 to GET, and an unknown path stays 404", async () => {
        const headers = { authorization: "Bearer key-ana" };
        for (const name of ["star", "delete"]) {
            const response = await fetch(`${server.url}/v1/boards/${boardId}/${name}`, { headers });
            expect(response.status, name).toBe(405);
        }
        expect((await fetch(`${server.url}/v1/boards/${boardId}/nothing`, { headers })).status).toBe(404);
    });

    test("the remote client refuses an unknown board with its code", async () => {
        const remote = remoteBoardService({ url: server.url, key: "key-ana", as: "person" });
        let code = "no refusal";
        try {
            await remote.preview("no-such-board", null);
        } catch (error) {
            code = codeOf(error);
        }
        expect(code).toBe("unknown_board");
        remote.close();
    });
});
