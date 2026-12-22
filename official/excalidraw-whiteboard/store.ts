import { Database } from "bun:sqlite";
import { randomUUID } from "crypto";
import type { BoardElement, MergeConflict, Op } from "./core/types";
import { assertCapacity, refuse } from "./core/types";
import { applyPatch } from "./core/patch";
import { mergeBoards, sameValue, settleAndVersion } from "./core/merge";
import { sortByIndex } from "./core/arrows";
import { markDeleted, setTextContent } from "./core/create";
import { drawPreview, emptyPreview } from "./preview";

export const REVISION_LIMIT = 500;
export const SAVE_KEY_LIMIT = 500;

const SCHEMA = `
CREATE TABLE IF NOT EXISTS boards (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  created_by TEXT NOT NULL,
  rev INTEGER NOT NULL,
  elements TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS board_cards (
  board_id TEXT PRIMARY KEY REFERENCES boards(id) ON DELETE CASCADE,
  updated_at INTEGER NOT NULL,
  starred INTEGER NOT NULL DEFAULT 0,
  blank INTEGER NOT NULL DEFAULT 0,
  preview TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS revisions (
  board_id TEXT NOT NULL,
  rev INTEGER NOT NULL,
  author TEXT NOT NULL,
  base_rev INTEGER NOT NULL,
  created_at INTEGER NOT NULL,
  changes TEXT NOT NULL,
  PRIMARY KEY (board_id, rev)
);
CREATE TABLE IF NOT EXISTS conflicts (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  board_id TEXT NOT NULL,
  rev INTEGER NOT NULL,
  element_id TEXT NOT NULL,
  field TEXT NOT NULL,
  base TEXT NOT NULL,
  mine TEXT NOT NULL,
  kept TEXT NOT NULL,
  author TEXT NOT NULL,
  resolved INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS save_keys (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  board_id TEXT NOT NULL,
  save_key TEXT NOT NULL,
  created_ids TEXT NOT NULL DEFAULT '[]',
  UNIQUE (board_id, save_key)
);
`;

// What a Library card shows lives in board_cards, away from boards.elements. A column stored after a
// large elements value is only reachable by reading through every overflow page of that value.
const INDEXES = `
CREATE INDEX IF NOT EXISTS board_cards_recent ON board_cards (updated_at DESC, board_id);
CREATE INDEX IF NOT EXISTS board_cards_starred_recent ON board_cards (starred, updated_at DESC, board_id);
CREATE INDEX IF NOT EXISTS conflicts_board ON conflicts (board_id, resolved);
`;

const CARD_JOIN = " FROM board_cards JOIN boards ON boards.id = board_cards.board_id";
const LIST_COLUMNS = `SELECT board_cards.board_id AS id, boards.title, boards.rev, boards.created_by, board_cards.updated_at, board_cards.starred${CARD_JOIN}`;
const LIBRARY_COLUMNS = `SELECT board_cards.board_id AS id, boards.title, boards.rev, boards.created_by, board_cards.updated_at, board_cards.starred, board_cards.blank${CARD_JOIN}`;
const LIST_ORDER = " ORDER BY board_cards.updated_at DESC, board_cards.board_id";

type BoardRow = { id: string; title: string; rev: number; elements: string };
type RevisionChange = { id: string; before: BoardElement | null; after: BoardElement | null };
type ConflictRow = {
  id: number;
  board_id: string;
  resolved: number;
  element_id: string;
  field: "text" | "deleted";
  base: string;
  mine: string;
  kept: string;
  author: string;
};

export type Board = { id: string; title: string; rev: number; elements: BoardElement[] };
export type BoardSummary = {
  id: string;
  title: string;
  rev: number;
  created_by: string;
  updated_at: number;
  starred: number;
  blank?: number;
};
export const BOARD_LIST_MAX = 200;
export type BoardList = { boards: BoardSummary[]; total: number };
export type OpenConflict = {
  id: number;
  elementId: string;
  field: "text" | "deleted";
  base: unknown;
  mine: unknown;
  kept: unknown;
  author: string;
};
export type PatchInput = { baseRev: number; author: string; ops: Op[]; key?: string };
// base holds the page's last known copy of each changed element. It is used only when baseRev has aged out.
export type SaveInput = { baseRev: number; author: string; changed: BoardElement[]; base?: BoardElement[]; key?: string };
type PageCopy = { changed: BoardElement[]; base: BoardElement[] };
export type WriteResult = { rev: number; createdIds: string[]; conflicts: OpenConflict[] };

export type BoardStore = {
  create(title: string, author: string): string;
  list(limit: number): BoardList;
  listStarred(limit: number): BoardList;
  setStarred(id: string, starred: boolean): void;
  deleteBoard(id: string): void;
  read(id: string): Board;
  preview(id: string): { svg: string; rev: number };
  readAt(id: string, rev: number): Board;
  patch(id: string, input: PatchInput): WriteResult;
  save(id: string, input: SaveInput): WriteResult;
  changesSince(id: string, rev: number, alsoIds?: readonly string[]): { rev: number; elements: BoardElement[] };
  openConflicts(id: string): OpenConflict[];
  resolveConflict(conflictId: number, choice: "mine" | "kept", author: string): { rev: number };
  close(): void;
};

export function openBoardStore(path: string): BoardStore {
  const db = new Database(path, { create: true });
  db.exec("PRAGMA busy_timeout = 5000; PRAGMA journal_mode = WAL;");
  db.exec(SCHEMA);
  db.transaction(() => migrateBoardCards(db)).immediate();
  db.exec(INDEXES);
  const runWrite = <T>(work: () => T): T => db.transaction(work).immediate();

  return {
    create(title, author) {
      const id = randomUUID();
      runWrite(() => {
        db.query("INSERT INTO boards (id, title, created_by, rev, elements) VALUES (?, ?, ?, 1, '[]')").run(id, title, author);
        db.query("INSERT INTO board_cards (board_id, updated_at, starred, blank, preview) VALUES (?, ?, 0, 1, ?)").run(
          id,
          Date.now(),
          emptyPreview(),
        );
      });
      return id;
    },
    list(limit) {
      return listSummaries(db, false, limit);
    },
    listStarred(limit) {
      return listSummaries(db, true, limit);
    },
    setStarred(id, starred) {
      runWrite(() => setStarred(db, id, starred));
    },
    deleteBoard(id) {
      runWrite(() => deleteBoard(db, id));
    },
    read(id) {
      return loadBoard(db, id);
    },
    preview(id) {
      return loadPreview(db, id);
    },
    readAt(id, rev) {
      const board = loadBoard(db, id);
      checkBaseRev(db, board, rev);
      return { ...board, rev, elements: rebuildAt(db, board, rev) };
    },
    patch(id, input) {
      return runWrite(() => patchOnce(db, id, input));
    },
    save(id, input) {
      return runWrite(() => saveOnce(db, id, input));
    },
    changesSince(id, rev, alsoIds) {
      return changesSince(db, id, rev, alsoIds ?? []);
    },
    openConflicts(id) {
      return db
        .query<ConflictRow, [string]>("SELECT * FROM conflicts WHERE board_id = ? AND resolved = 0 ORDER BY id")
        .all(id)
        .map(conflictView);
    },
    resolveConflict(conflictId, choice, author) {
      return runWrite(() => resolveConflict(db, conflictId, choice, author));
    },
    close() {
      db.close();
    },
  };
}

// Runs in one write transaction, so two processes opening an old store cannot both migrate it.
// A corrupt drawing gets the empty card instead of failing the open; the board itself is left untouched.
const BACKFILL_PAGE = 100;
type UncardedRow = { id: string; elements: string; stored_updated_at: number; starred: number };
function migrateBoardCards(db: Database): void {
  db.exec("DROP INDEX IF EXISTS boards_recent; DROP INDEX IF EXISTS boards_starred_recent;");
  const columns = new Set(db.query<{ name: string }, []>("PRAGMA table_info(boards)").all().map((column) => column.name));
  const storedUpdatedAt = columns.has("updated_at") ? "boards.updated_at" : "0";
  const storedStarred = columns.has("starred") ? "boards.starred" : "0";
  const page = db.query<UncardedRow, [string, number]>(
    `SELECT id, elements, ${storedUpdatedAt} AS stored_updated_at, ${storedStarred} AS starred FROM boards
     WHERE id > ? AND NOT EXISTS (SELECT 1 FROM board_cards WHERE board_cards.board_id = boards.id)
     ORDER BY id LIMIT ?`,
  );
  const newestRevision = db.query<{ created_at: number }, [string]>(
    "SELECT created_at FROM revisions WHERE board_id = ? ORDER BY rev DESC LIMIT 1",
  );
  const insert = db.query("INSERT INTO board_cards (board_id, updated_at, starred, blank, preview) VALUES (?, ?, ?, ?, ?)");
  let after = "";
  for (;;) {
    const rows = page.all(after, BACKFILL_PAGE);
    if (rows.length === 0) {
      return;
    }
    for (const row of rows) {
      const updatedAt = row.stored_updated_at > 0 ? row.stored_updated_at : (newestRevision.get(row.id)?.created_at ?? Date.now());
      const card = cardFromStoredJson(row.elements);
      insert.run(row.id, updatedAt, row.starred, card.blank, card.preview);
    }
    after = rows[rows.length - 1].id;
  }
}

function cardFromStoredJson(json: string): Card {
  try {
    return drawCard(JSON.parse(json));
  } catch {
    return { preview: emptyPreview(), blank: 1 };
  }
}

type Card = { preview: string; blank: number };

// A drawing is blank when nothing in it is drawable, which is when drawPreview returns the placeholder.
function drawCard(elements: readonly BoardElement[]): Card {
  const preview = drawPreview(elements);
  return { preview, blank: preview === emptyPreview() ? 1 : 0 };
}

function starredFilter(starredOnly: boolean): string {
  return starredOnly ? " WHERE board_cards.starred = 1" : "";
}

export function boardSummaryQuery(starredOnly: boolean, withBlank = false): string {
  return `${withBlank ? LIBRARY_COLUMNS : LIST_COLUMNS}${starredFilter(starredOnly)}${LIST_ORDER} LIMIT ?`;
}

export function boardCountQuery(starredOnly: boolean): string {
  return `SELECT COUNT(*) AS total FROM board_cards${starredFilter(starredOnly)}`;
}

// One page of summaries plus the size of the whole list, so callers can say how many were left out.
export function listSummaries(db: Database, starredOnly: boolean, limit: number, withBlank = false): BoardList {
  return db.transaction((): BoardList => {
    const boards = db.query<BoardSummary, [number]>(boardSummaryQuery(starredOnly, withBlank)).all(limit);
    const counted = db.query<{ total: number }, []>(boardCountQuery(starredOnly)).get();
    return { boards, total: counted?.total ?? 0 };
  })();
}

function setStarred(db: Database, id: string, starred: boolean): void {
  const result = db.query("UPDATE board_cards SET starred = ? WHERE board_id = ?").run(starred ? 1 : 0, id);
  if (result.changes === 0) {
    refuse("unknown_board", `no board with id ${id}`);
  }
}

// Removes the board with its revisions, conflicts and save keys. The caller runs it in one transaction.
function deleteBoard(db: Database, id: string): void {
  loadBoard(db, id);
  db.query("DELETE FROM revisions WHERE board_id = ?").run(id);
  db.query("DELETE FROM conflicts WHERE board_id = ?").run(id);
  db.query("DELETE FROM save_keys WHERE board_id = ?").run(id);
  db.query("DELETE FROM board_cards WHERE board_id = ?").run(id);
  db.query("DELETE FROM boards WHERE id = ?").run(id);
}

// boards.rev sits before elements in the row, so reading it does not touch the drawing.
function loadPreview(db: Database, id: string): { svg: string; rev: number } {
  const row = db
    .query<{ preview: string; rev: number }, [string]>(
      "SELECT board_cards.preview, boards.rev FROM board_cards JOIN boards ON boards.id = board_cards.board_id WHERE board_cards.board_id = ?",
    )
    .get(id);
  if (!row) {
    refuse("unknown_board", `no board with id ${id}`);
  }
  return { svg: row.preview, rev: row.rev };
}

function loadBoard(db: Database, id: string): Board {
  const row = db
    .query<BoardRow, [string]>("SELECT id, title, rev, elements FROM boards WHERE id = ?")
    .get(id);
  if (!row) {
    refuse("unknown_board", `no board with id ${id}`);
  }
  return { id: row.id, title: row.title, rev: row.rev, elements: JSON.parse(row.elements) };
}

// Revision N holds the before and after values that produced state N from state N-1,
// so the oldest state that can be rebuilt is one below the oldest kept revision.
function oldestBaseRev(db: Database, board: Board): number {
  const row = db
    .query<{ oldest: number | null }, [string]>("SELECT MIN(rev) AS oldest FROM revisions WHERE board_id = ?")
    .get(board.id);
  const oldest = row?.oldest;
  return oldest === null || oldest === undefined ? board.rev : oldest - 1;
}

function isWholeRevision(board: Board, rev: number): boolean {
  return Number.isInteger(rev) && rev >= 1 && rev <= board.rev;
}

function checkBaseRev(db: Database, board: Board, baseRev: number): void {
  const oldest = oldestBaseRev(db, board);
  if (!isWholeRevision(board, baseRev) || baseRev < oldest) {
    refuse("invalid_base_revision", `base revision ${baseRev} is outside ${oldest}..${board.rev}`);
  }
}

// A base revision that has aged out can only be replaced by the page's own copies, so it
// is used only when the save sent them.
function baseElementsFor(db: Database, board: Board, baseRev: number, pageCopy: PageCopy | undefined): BoardElement[] {
  if (pageCopy !== undefined && isWholeRevision(board, baseRev) && baseRev < oldestBaseRev(db, board)) {
    return headWithPageCopies(board.elements, pageCopy);
  }
  checkBaseRev(db, board, baseRev);
  return rebuildAt(db, board, baseRev);
}

// The head with each changed element put back as the page last knew it, or dropped when the
// page had never seen it.
function headWithPageCopies(head: readonly BoardElement[], pageCopy: PageCopy): BoardElement[] {
  const changedIds = new Set(pageCopy.changed.map((element) => element.id));
  const copies = new Map(pageCopy.base.map((element) => [element.id, element]));
  const unchanged = head.filter((element) => !changedIds.has(element.id));
  const fromPage: BoardElement[] = [];
  for (const id of changedIds) {
    const copy = copies.get(id);
    if (copy) {
      fromPage.push(copy);
    }
  }
  return [...unchanged, ...fromPage];
}

function rebuildAt(db: Database, board: Board, targetRev: number): BoardElement[] {
  const byId = new Map(board.elements.map((element) => [element.id, element]));
  const rows = db
    .query<{ changes: string }, [string, number]>(
      "SELECT changes FROM revisions WHERE board_id = ? AND rev > ? ORDER BY rev DESC",
    )
    .all(board.id, targetRev);
  for (const row of rows) {
    for (const change of JSON.parse(row.changes) as RevisionChange[]) {
      if (change.before === null) {
        byId.delete(change.id);
      } else {
        byId.set(change.id, change.before);
      }
    }
  }
  return sortByIndex([...byId.values()]);
}

function diffElements(previous: readonly BoardElement[], next: readonly BoardElement[]): RevisionChange[] {
  const previousById = new Map(previous.map((element) => [element.id, element]));
  const nextIds = new Set(next.map((element) => element.id));
  const changes: RevisionChange[] = [];
  for (const element of next) {
    const before = previousById.get(element.id);
    if (!before || !sameValue(before, element)) {
      changes.push({ id: element.id, before: before ?? null, after: element });
    }
  }
  for (const element of previous) {
    if (!nextIds.has(element.id)) {
      changes.push({ id: element.id, before: element, after: null });
    }
  }
  return changes;
}

function writeHead(db: Database, board: Board, next: BoardElement[], author: string, baseRev: number): number {
  assertCapacity(next);
  const changes = diffElements(board.elements, next);
  if (changes.length === 0) {
    return board.rev;
  }
  const rev = board.rev + 1;
  db.query("INSERT INTO revisions (board_id, rev, author, base_rev, created_at, changes) VALUES (?, ?, ?, ?, ?, ?)").run(
    board.id,
    rev,
    author,
    baseRev,
    Date.now(),
    JSON.stringify(changes),
  );
  db.query("DELETE FROM revisions WHERE board_id = ? AND rev <= ?").run(board.id, rev - REVISION_LIMIT);
  db.query("UPDATE boards SET rev = ?, elements = ? WHERE id = ?").run(rev, JSON.stringify(next), board.id);
  const card = drawCard(next);
  db.query("UPDATE board_cards SET updated_at = ?, blank = ?, preview = ? WHERE board_id = ?").run(
    Date.now(),
    card.blank,
    card.preview,
    board.id,
  );
  return rev;
}

function commit(
  db: Database,
  boardId: string,
  baseRev: number,
  author: string,
  buildMine: (base: BoardElement[], head: BoardElement[]) => BoardElement[],
  pageCopy?: PageCopy,
): { rev: number; conflicts: OpenConflict[] } {
  const board = loadBoard(db, boardId);
  const base = baseElementsFor(db, board, baseRev, pageCopy);
  const merged = mergeBoards(base, buildMine(base, board.elements), board.elements);
  const rev = writeHead(db, board, merged.elements, author, baseRev);
  return { rev, conflicts: insertConflicts(db, boardId, rev, author, merged.conflicts) };
}

// A key seen before changes nothing and reports the board as it stands now, with the
// created ids of the first write that used the key.
function patchOnce(db: Database, boardId: string, input: PatchInput): WriteResult {
  const earlier = findKey(db, boardId, input.key);
  if (earlier) {
    return { rev: loadBoard(db, boardId).rev, createdIds: earlier, conflicts: [] };
  }
  let createdIds: string[] = [];
  const result = commit(db, boardId, input.baseRev, input.author, (base, head) => {
    const applied = applyPatch(base, input.ops, head);
    createdIds = applied.createdIds;
    return applied.elements;
  });
  rememberKey(db, boardId, input.key, createdIds);
  return { ...result, createdIds };
}

// A key seen before changes nothing and reports the board as it stands now.
function saveOnce(db: Database, boardId: string, input: SaveInput): WriteResult {
  const earlier = findKey(db, boardId, input.key);
  if (earlier) {
    return { rev: loadBoard(db, boardId).rev, createdIds: [], conflicts: [] };
  }
  const pageCopy = input.base === undefined ? undefined : { changed: input.changed, base: input.base };
  const result = commit(db, boardId, input.baseRev, input.author, (base) => overlay(base, input.changed), pageCopy);
  rememberKey(db, boardId, input.key, []);
  return { ...result, createdIds: [] };
}

function findKey(db: Database, boardId: string, key: string | undefined): string[] | undefined {
  if (key === undefined) {
    return undefined;
  }
  const row = db
    .query<{ created_ids: string }, [string, string]>("SELECT created_ids FROM save_keys WHERE board_id = ? AND save_key = ?")
    .get(boardId, key);
  return row === null ? undefined : (JSON.parse(row.created_ids) as string[]);
}

function rememberKey(db: Database, boardId: string, key: string | undefined, createdIds: string[]): void {
  if (key === undefined) {
    return;
  }
  db.query("INSERT INTO save_keys (board_id, save_key, created_ids) VALUES (?, ?, ?)").run(boardId, key, JSON.stringify(createdIds));
  db.query(
    `DELETE FROM save_keys WHERE board_id = ? AND seq <=
       (SELECT seq FROM save_keys WHERE board_id = ? ORDER BY seq DESC LIMIT 1 OFFSET ?)`,
  ).run(boardId, boardId, SAVE_KEY_LIMIT);
}

function overlay(base: BoardElement[], changed: BoardElement[]): BoardElement[] {
  const byId = new Map(base.map((element) => [element.id, element]));
  for (const element of changed) {
    byId.set(element.id, element);
  }
  return [...byId.values()];
}

function insertConflicts(
  db: Database,
  boardId: string,
  rev: number,
  author: string,
  conflicts: MergeConflict[],
): OpenConflict[] {
  return conflicts.map((conflict) => {
    const stored = storeOpenConflict(db, boardId, rev, author, conflict);
    return conflictView(stored);
  });
}

// An open conflict with the same element, field, mine and kept is already on record,
// so the existing row is returned instead of a second one.
function storeOpenConflict(db: Database, boardId: string, rev: number, author: string, conflict: MergeConflict): ConflictRow {
  const mine = JSON.stringify(conflict.mine);
  const kept = JSON.stringify(conflict.kept);
  const existing = db
    .query<ConflictRow, [string, string, string, string, string]>(
      "SELECT * FROM conflicts WHERE board_id = ? AND resolved = 0 AND element_id = ? AND field = ? AND mine = ? AND kept = ? ORDER BY id LIMIT 1",
    )
    .get(boardId, conflict.elementId, conflict.field, mine, kept);
  if (existing) {
    return existing;
  }
  return db
    .query<ConflictRow, [string, number, string, string, string, string, string, string]>(
      "INSERT INTO conflicts (board_id, rev, element_id, field, base, mine, kept, author) VALUES (?, ?, ?, ?, ?, ?, ?, ?) RETURNING *",
    )
    .get(boardId, rev, conflict.elementId, conflict.field, JSON.stringify(conflict.base), mine, kept, author) as ConflictRow;
}

function conflictView(row: ConflictRow): OpenConflict {
  return {
    id: row.id,
    elementId: row.element_id,
    field: row.field,
    base: JSON.parse(row.base),
    mine: JSON.parse(row.mine),
    kept: JSON.parse(row.kept),
    author: row.author,
  };
}

// The reply holds every element changed after rev, plus the current version of alsoIds
// so a page learns the stored state of what it just sent. A rev older than the kept
// revisions gets the whole board, deleted elements included.
function changesSince(
  db: Database,
  id: string,
  rev: number,
  alsoIds: readonly string[],
): { rev: number; elements: BoardElement[] } {
  const board = loadBoard(db, id);
  if (!isWholeRevision(board, rev)) {
    refuse("invalid_base_revision", `revision ${rev} is outside 1..${board.rev}`);
  }
  if (rev < oldestBaseRev(db, board)) {
    return { rev: board.rev, elements: board.elements };
  }
  const rows = db
    .query<{ changes: string }, [string, number]>("SELECT changes FROM revisions WHERE board_id = ? AND rev > ?")
    .all(id, rev);
  const touched = new Set<string>();
  for (const row of rows) {
    for (const change of JSON.parse(row.changes) as RevisionChange[]) {
      touched.add(change.id);
    }
  }
  for (const elementId of alsoIds) {
    touched.add(elementId);
  }
  return { rev: board.rev, elements: board.elements.filter((element) => touched.has(element.id)) };
}

// Each choice adopts that side's value: "mine" takes mine's text or status, "kept" takes head's.
// A merged element is live, so only a deleted status changes the board.
function resolveConflict(db: Database, conflictId: number, choice: "mine" | "kept", author: string): { rev: number } {
  const row = db.query<ConflictRow, [number]>("SELECT * FROM conflicts WHERE id = ?").get(conflictId);
  if (!row) {
    refuse("unknown_conflict", `no conflict with id ${conflictId}`);
  }
  if (row.resolved === 1) {
    refuse("conflict_closed", `conflict ${conflictId} is already resolved`);
  }
  if (choice !== "mine" && choice !== "kept") {
    refuse("bad_choice", `choice must be "mine" or "kept"`);
  }
  const conflict = conflictView(row);
  const board = loadBoard(db, row.board_id);
  const applied = applyChoice(board.elements, conflict, choice);
  const rev = writeHead(db, board, settleAndVersion(board.elements, applied), author, board.rev);
  db.query("UPDATE conflicts SET resolved = 1 WHERE id = ?").run(conflictId);
  return { rev };
}

function applyChoice(elements: BoardElement[], conflict: OpenConflict, choice: "mine" | "kept"): BoardElement[] {
  const chosen = choice === "mine" ? conflict.mine : conflict.kept;
  return elements.map((element) =>
    element.id === conflict.elementId ? adoptValue(element, conflict.field, chosen) : element,
  );
}

function adoptValue(element: BoardElement, field: "text" | "deleted", value: unknown): BoardElement {
  if (field === "text" && typeof value === "string" && !element.isDeleted) {
    return setTextContent(element, value);
  }
  if (field === "deleted" && value === "deleted") {
    return markDeleted(element);
  }
  return element;
}
