import { afterAll, describe, expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { openBoardStore } from "../store";
import { emptyPreview } from "../preview";
import { removeScratchFiles, scratchPath } from "./scratch";

afterAll(removeScratchFiles);

// The boards and revisions tables as they were before updated_at and starred existed.
function writeOldStore(path: string): void {
    const db = new Database(path, { create: true });
    db.exec(`
CREATE TABLE boards (id TEXT PRIMARY KEY, title TEXT NOT NULL, created_by TEXT NOT NULL, rev INTEGER NOT NULL, elements TEXT NOT NULL);
CREATE TABLE revisions (board_id TEXT NOT NULL, rev INTEGER NOT NULL, author TEXT NOT NULL, base_rev INTEGER NOT NULL, created_at INTEGER NOT NULL, changes TEXT NOT NULL, PRIMARY KEY (board_id, rev));
INSERT INTO boards (id, title, created_by, rev, elements) VALUES ('old-1', 'Old', 'person', 1, '[]');
`);
    db.close();
}

describe("opening a store from before the board columns existed", () => {
    test("two handles opened one after the other both migrate it without error, and the row keeps its data", () => {
        const path = scratchPath("migrate-old");
        writeOldStore(path);
        openBoardStore(path).close();
        const store = openBoardStore(path);
        const list = store.list(200);
        store.close();
        expect(list.boards.map((summary) => [summary.id, summary.starred, summary.updated_at > 0])).toEqual([["old-1", 0, true]]);
    });
});

const BOX = JSON.stringify([{ id: "a", type: "rectangle", x: 0, y: 0, width: 10, height: 10, isDeleted: false, angle: 0 }]);
const REVISIONS = `CREATE TABLE revisions (board_id TEXT NOT NULL, rev INTEGER NOT NULL, author TEXT NOT NULL, base_rev INTEGER NOT NULL, created_at INTEGER NOT NULL, changes TEXT NOT NULL, PRIMARY KEY (board_id, rev));`;

function cardRows(path: string): Array<{ board_id: string; updated_at: number; starred: number; blank: number; preview: string }> {
    const db = new Database(path, { readonly: true });
    const rows = db.query<{ board_id: string; updated_at: number; starred: number; blank: number; preview: string }, []>("SELECT * FROM board_cards ORDER BY board_id").all();
    db.close();
    return rows;
}

describe("opening a store made by main", () => {
    function writeMainStore(path: string): void {
        const db = new Database(path, { create: true });
        db.exec(`
CREATE TABLE boards (id TEXT PRIMARY KEY, title TEXT NOT NULL, created_by TEXT NOT NULL, rev INTEGER NOT NULL, elements TEXT NOT NULL);
${REVISIONS}
INSERT INTO revisions VALUES ('drawn', 3, 'person', 2, 7000, '[]');
`);
        const insert = db.query("INSERT INTO boards (id, title, created_by, rev, elements) VALUES (?, ?, 'person', 3, ?)");
        insert.run("drawn", "Drawn", BOX);
        insert.run("empty", "Empty", "[]");
        insert.run("corrupt", "Corrupt", '[{"id": "a", ');
        db.close();
    }

    test("every board gets a card, and a corrupt drawing gets the empty card and still fails when opened", () => {
        const path = scratchPath("migrate-main");
        writeMainStore(path);
        const store = openBoardStore(path);
        const cards = new Map(cardRows(path).map((row) => [row.board_id, row]));
        expect([...cards.keys()].sort()).toEqual(["corrupt", "drawn", "empty"]);
        expect(cards.get("drawn")?.blank).toBe(0);
        expect(cards.get("drawn")?.preview).toContain("<rect");
        expect(cards.get("drawn")?.updated_at).toBe(7000);
        expect(cards.get("empty")?.blank).toBe(1);
        expect(cards.get("corrupt")?.blank).toBe(1);
        expect(cards.get("corrupt")?.preview).toBe(emptyPreview());
        expect(() => store.read("corrupt")).toThrow();
        expect(store.list(200).total).toBe(3);
        store.close();
        const db = new Database(path, { readonly: true });
        expect(db.query<{ elements: string }, []>("SELECT elements FROM boards WHERE id = 'corrupt'").get()?.elements).toBe('[{"id": "a", ');
        db.close();
    });

    test("migrating more boards than one page covers fills them all, and a second open changes nothing", () => {
        const path = scratchPath("migrate-pages");
        const db = new Database(path, { create: true });
        db.exec(`CREATE TABLE boards (id TEXT PRIMARY KEY, title TEXT NOT NULL, created_by TEXT NOT NULL, rev INTEGER NOT NULL, elements TEXT NOT NULL);\n${REVISIONS}`);
        const insert = db.query("INSERT INTO boards VALUES (?, 'T', 'person', 1, ?)");
        for (let index = 0; index < 250; index += 1) {
            insert.run(`b${String(index).padStart(3, "0")}`, BOX);
        }
        db.close();
        openBoardStore(path).close();
        const first = cardRows(path);
        expect(first).toHaveLength(250);
        openBoardStore(path).close();
        expect(cardRows(path)).toEqual(first);
    });

    test("deleting a board removes its card", () => {
        const path = scratchPath("migrate-delete");
        const store = openBoardStore(path);
        const id = store.create("Gone", "person");
        expect(cardRows(path)).toHaveLength(1);
        store.deleteBoard(id);
        expect(cardRows(path)).toHaveLength(0);
        store.close();
    });
});

describe("opening a store from an earlier build of the Library", () => {
    test("the star and update time carry over, and the old indexes are dropped", () => {
        const path = scratchPath("migrate-earlier");
        const db = new Database(path, { create: true });
        db.exec(`
CREATE TABLE boards (id TEXT PRIMARY KEY, title TEXT NOT NULL, created_by TEXT NOT NULL, rev INTEGER NOT NULL, elements TEXT NOT NULL, updated_at INTEGER NOT NULL DEFAULT 0, starred INTEGER NOT NULL DEFAULT 0, preview TEXT NOT NULL DEFAULT '');
CREATE INDEX boards_recent ON boards (updated_at DESC, id);
CREATE INDEX boards_starred_recent ON boards (starred, updated_at DESC, id);
${REVISIONS}
INSERT INTO boards VALUES ('liked', 'Liked', 'person', 1, '${BOX}', 4000, 1, 'stale');
INSERT INTO boards VALUES ('plain', 'Plain', 'agent', 1, '[]', 5000, 0, 'stale');
`);
        db.close();
        const store = openBoardStore(path);
        const list = store.list(200);
        expect(list.boards.map((board) => [board.id, board.starred, board.updated_at])).toEqual([
            ["plain", 0, 5000],
            ["liked", 1, 4000],
        ]);
        expect(store.listStarred(200).boards.map((board) => board.id)).toEqual(["liked"]);
        expect(cardRows(path).find((row) => row.board_id === "liked")?.preview).toContain("<rect");
        store.close();
        const check = new Database(path, { readonly: true });
        const names = check.query<{ name: string }, []>("SELECT name FROM sqlite_master WHERE type = 'index'").all().map((row) => row.name);
        check.close();
        expect(names).not.toContain("boards_recent");
        expect(names).toContain("board_cards_recent");
    });
});
