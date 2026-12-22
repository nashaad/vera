import { afterAll, describe, expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { openBoardStore } from "../store";
import { BoardRefusal } from "../core/types";
import { removeScratchFiles, scratchPath } from "./scratch";

afterAll(removeScratchFiles);

function countRows(path: string, table: string, boardId: string): number {
  const db = new Database(path, { readonly: true });
  const row = db.query<{ count: number }, [string]>(`SELECT COUNT(*) AS count FROM ${table} WHERE board_id = ?`).get(boardId);
  db.close();
  return row?.count ?? 0;
}

function refusalCode(run: () => unknown): string {
  try {
    run();
  } catch (error) {
    if (error instanceof BoardRefusal) {
      return error.code;
    }
    throw error;
  }
  return "no refusal";
}

describe("boards starred and updated_at", () => {
  test("a new board is unstarred and dated now", () => {
    const store = openBoardStore(scratchPath("fresh-columns"));
    const before = Date.now();
    const boardId = store.create("Fresh", "person");
    const [summary] = store.list(200).boards;
    expect(summary.id).toBe(boardId);
    expect(summary.created_by).toBe("person");
    expect(summary.starred).toBe(0);
    expect(summary.updated_at).toBeGreaterThanOrEqual(before);
    expect(summary.updated_at).toBeLessThanOrEqual(Date.now());
    store.close();
  });

  test("starring and unstarring moves a board in and out of the starred list", () => {
    const store = openBoardStore(scratchPath("star"));
    const kept = store.create("Kept", "person");
    store.create("Plain", "agent");
    store.setStarred(kept, true);
    expect(store.listStarred(200).boards.map((summary) => summary.id)).toEqual([kept]);
    expect(store.list(200).boards.find((summary) => summary.id === kept)?.starred).toBe(1);
    store.setStarred(kept, false);
    expect(store.listStarred(200).boards).toEqual([]);
    store.close();
  });

  test("starring an unknown board is refused", () => {
    const store = openBoardStore(scratchPath("star-unknown"));
    expect(refusalCode(() => store.setStarred("missing", true))).toBe("unknown_board");
    store.close();
  });

  test("starring does not count as a change", () => {
    const store = openBoardStore(scratchPath("star-keeps-time"));
    const boardId = store.create("Still", "person");
    const before = store.list(200).boards[0].updated_at;
    Bun.sleepSync(3);
    store.setStarred(boardId, true);
    expect(store.list(200).boards[0].updated_at).toBe(before);
    store.close();
  });

  test("the list is newest change first, and a saved change moves a board to the top", () => {
    const store = openBoardStore(scratchPath("order"));
    const first = store.create("First", "person");
    Bun.sleepSync(3);
    const second = store.create("Second", "agent");
    Bun.sleepSync(3);
    const firstRev = store.list(200).boards.find((summary) => summary.id === first)!.rev;
    store.patch(first, {
      baseRev: firstRev,
      author: "person",
      ops: [{ op: "add", element: { type: "box", x: 0, y: 0, text: "Edit" } }],
    });
    expect(store.list(200).boards.map((summary) => summary.id)).toEqual([first, second]);
    store.close();
  });

  test("deleting a board removes its revisions, conflicts and save keys and nothing else", () => {
    const path = scratchPath("delete");
    const store = openBoardStore(path);
    const keep = store.create("Keep", "person");
    const gone = store.create("Gone", "person");
    const seeded = store.patch(gone, {
      baseRev: 1,
      author: "person",
      ops: [{ op: "add", element: { type: "box", x: 0, y: 0, text: "Host" } }],
      key: "gone-1",
    });
    const boxId = seeded.createdIds[0];
    const vera = store.patch(gone, {
      baseRev: seeded.rev,
      author: "agent",
      ops: [{ op: "change", id: boxId, set: { text: "Vera host" } }],
    });
    const clash = store.patch(gone, {
      baseRev: seeded.rev,
      author: "person",
      ops: [{ op: "change", id: boxId, set: { text: "Person host" } }],
      key: "gone-2",
    });
    expect(clash.conflicts.length).toBeGreaterThan(0);
    store.patch(keep, { baseRev: 1, author: "person", ops: [{ op: "add", element: { type: "box", x: 0, y: 0 } }] });
    expect(vera.rev).toBeGreaterThan(seeded.rev);
    expect(countRows(path, "revisions", gone)).toBeGreaterThan(0);
    expect(countRows(path, "conflicts", gone)).toBeGreaterThan(0);
    expect(countRows(path, "save_keys", gone)).toBeGreaterThan(0);
    const keepRevisions = countRows(path, "revisions", keep);

    store.deleteBoard(gone);

    expect(countRows(path, "revisions", gone)).toBe(0);
    expect(countRows(path, "conflicts", gone)).toBe(0);
    expect(countRows(path, "save_keys", gone)).toBe(0);
    expect(store.list(200).boards.map((summary) => summary.id)).toEqual([keep]);
    expect(countRows(path, "revisions", keep)).toBe(keepRevisions);
    expect(refusalCode(() => store.read(gone))).toBe("unknown_board");
    expect(refusalCode(() => store.deleteBoard(gone))).toBe("unknown_board");
    store.close();
  });

  test("a store made before updated_at and starred existed opens with both columns", () => {
    const path = scratchPath("old-schema");
    const old = new Database(path, { create: true });
    old.exec(`
      CREATE TABLE boards (id TEXT PRIMARY KEY, title TEXT NOT NULL, created_by TEXT NOT NULL, rev INTEGER NOT NULL, elements TEXT NOT NULL);
      CREATE TABLE revisions (board_id TEXT NOT NULL, rev INTEGER NOT NULL, author TEXT NOT NULL, base_rev INTEGER NOT NULL,
        created_at INTEGER NOT NULL, changes TEXT NOT NULL, PRIMARY KEY (board_id, rev));
      INSERT INTO boards VALUES ('old-a', 'Old A', 'person', 3, '[]');
      INSERT INTO boards VALUES ('old-b', 'Old B', 'agent', 1, '[]');
      INSERT INTO revisions VALUES ('old-a', 2, 'person', 1, 1000, '[]');
      INSERT INTO revisions VALUES ('old-a', 3, 'agent', 2, 5000, '[]');
    `);
    old.close();

    const before = Date.now();
    const store = openBoardStore(path);
    const summaries = store.list(200).boards;
    const byId = new Map(summaries.map((summary) => [summary.id, summary]));
    expect(byId.get("old-a")?.updated_at).toBe(5000);
    expect(byId.get("old-a")?.starred).toBe(0);
    expect(byId.get("old-b")?.updated_at).toBeGreaterThanOrEqual(before);
    store.setStarred("old-b", true);
    expect(store.listStarred(200).boards.map((summary) => summary.id)).toEqual(["old-b"]);
    store.close();

    const reopened = openBoardStore(path);
    expect(reopened.list(200).boards).toHaveLength(2);
    reopened.close();
  });
});
