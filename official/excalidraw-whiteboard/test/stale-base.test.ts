import { afterAll, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { openBoardStore } from "../store";
import type { BoardStore } from "../store";
import { BoardRefusal } from "../core/types";
import type { BoardElement, Op } from "../core/types";
import { labelIdFor, setTextContent } from "../core/create";
import { findElement } from "./support";

const OUT_DIR = join(import.meta.dir, "..", "out", "stale-base-test");
const openedPaths: string[] = [];
const openedStores: BoardStore[] = [];
const AGED_EDITS = 600;

afterAll(() => {
  for (const store of openedStores) {
    store.close();
  }
  for (const path of openedPaths) {
    for (const suffix of ["", "-wal", "-shm"]) {
      if (existsSync(path + suffix)) {
        rmSync(path + suffix);
      }
    }
  }
});

function openScratchStore(): BoardStore {
  mkdirSync(OUT_DIR, { recursive: true });
  const path = join(OUT_DIR, `${crypto.randomUUID()}.sqlite`);
  openedPaths.push(path);
  const store = openBoardStore(path);
  openedStores.push(store);
  return store;
}

// Two boxes, e1 with the text "Old" and e2 at x 400. The page reads the board at this revision.
function seedBoard(store: BoardStore): { boardId: string; pageRev: number } {
  const boardId = store.create("Board", "person");
  const ops: Op[] = [
    { op: "add", element: { id: "e1", type: "box", x: 0, y: 0, width: 200, height: 100, text: "Old" } },
    { op: "add", element: { id: "e2", type: "box", x: 400, y: 0, width: 200, height: 100, text: "Other" } },
  ];
  store.patch(boardId, { baseRev: 1, author: "agent", ops });
  return { boardId, pageRev: store.read(boardId).rev };
}

function agentEdit(store: BoardStore, boardId: string, ops: Op[]): void {
  store.patch(boardId, { baseRev: store.read(boardId).rev, author: "agent", ops });
}

function moveE2(step: number): Op[] {
  return [{ op: "change", id: "e2", set: { x: 400 + step } }];
}

// Makes the page's base revision older than the kept window.
function agedOutEdits(store: BoardStore, boardId: string, edits: number): void {
  for (let step = 1; step <= edits; step += 1) {
    agentEdit(store, boardId, moveE2(step));
  }
}

function textOf(store: BoardStore, boardId: string, shapeId: string): unknown {
  return (findElement(store.read(boardId).elements, labelIdFor(shapeId)) as { text?: unknown }).text;
}

describe("a page that missed more than the kept revisions", () => {
  test("a moved box is saved and the other edits are all kept", () => {
    const store = openScratchStore();
    const { boardId, pageRev } = seedBoard(store);
    const pageCopy = findElement(store.readAt(boardId, pageRev).elements, "e1");
    agedOutEdits(store, boardId, AGED_EDITS);

    const result = store.save(boardId, {
      baseRev: pageRev,
      author: "page",
      changed: [{ ...pageCopy, x: 50 } as BoardElement],
      base: [pageCopy],
      key: "move-e1",
    });

    const stored = store.read(boardId).elements;
    expect(result.rev).toBe(pageRev + AGED_EDITS + 1);
    expect(result.conflicts).toEqual([]);
    expect(findElement(stored, "e1").x).toBe(50);
    expect(findElement(stored, "e2").x).toBe(400 + AGED_EDITS);
  });

  test("a position change does not conflict with a text change made during the gap", () => {
    const store = openScratchStore();
    const { boardId, pageRev } = seedBoard(store);
    const pageCopy = findElement(store.readAt(boardId, pageRev).elements, "e1");
    agentEdit(store, boardId, [{ op: "change", id: "e1", set: { text: "Agent" } }]);
    agedOutEdits(store, boardId, AGED_EDITS - 1);

    const result = store.save(boardId, {
      baseRev: pageRev,
      author: "page",
      changed: [{ ...pageCopy, x: 50 } as BoardElement],
      base: [pageCopy],
      key: "move-e1",
    });

    expect(result.conflicts).toEqual([]);
    expect(store.openConflicts(boardId)).toEqual([]);
    expect(findElement(store.read(boardId).elements, "e1").x).toBe(50);
    expect(textOf(store, boardId, "e1")).toBe("Agent");
  });

  test("a text change on both sides keeps the stored text and records one conflict", () => {
    const store = openScratchStore();
    const { boardId, pageRev } = seedBoard(store);
    const pageLabel = findElement(store.readAt(boardId, pageRev).elements, labelIdFor("e1"));
    agentEdit(store, boardId, [{ op: "change", id: "e1", set: { text: "Agent" } }]);
    agedOutEdits(store, boardId, AGED_EDITS - 1);

    const result = store.save(boardId, {
      baseRev: pageRev,
      author: "page",
      changed: [setTextContent(pageLabel, "Page")],
      base: [pageLabel],
      key: "text-e1",
    });

    expect(textOf(store, boardId, "e1")).toBe("Agent");
    expect(result.conflicts).toHaveLength(1);
    expect(result.conflicts[0]).toMatchObject({ elementId: labelIdFor("e1"), field: "text", mine: "Page", kept: "Agent" });
    expect(store.openConflicts(boardId)).toHaveLength(1);
  });

  test("a save with an aged-out base and no base field is refused", () => {
    const store = openScratchStore();
    const { boardId, pageRev } = seedBoard(store);
    const pageCopy = findElement(store.readAt(boardId, pageRev).elements, "e1");
    agedOutEdits(store, boardId, AGED_EDITS);

    expect(() =>
      store.save(boardId, { baseRev: pageRev, author: "page", changed: [{ ...pageCopy, x: 50 } as BoardElement], key: "no-base" }),
    ).toThrow(BoardRefusal);
  });

  test("an agent patch on an aged-out revision is still refused", () => {
    const store = openScratchStore();
    const { boardId, pageRev } = seedBoard(store);
    agedOutEdits(store, boardId, AGED_EDITS);

    expect(() => store.patch(boardId, { baseRev: pageRev, author: "agent", ops: moveE2(1), key: "old-patch" })).toThrow(BoardRefusal);
  });

  test("a base that is still rebuildable is ignored", () => {
    const store = openScratchStore();
    const { boardId, pageRev } = seedBoard(store);
    const pageCopy = findElement(store.readAt(boardId, pageRev).elements, "e1");
    agentEdit(store, boardId, [{ op: "change", id: "e1", set: { text: "Agent" } }]);
    const wrongBase = { ...pageCopy, text: "Elsewhere" } as BoardElement;

    store.save(boardId, {
      baseRev: pageRev,
      author: "page",
      changed: [{ ...pageCopy, x: 50 } as BoardElement],
      base: [wrongBase],
      key: "rebuildable",
    });

    expect(findElement(store.read(boardId).elements, "e1").x).toBe(50);
    expect(textOf(store, boardId, "e1")).toBe("Agent");
    expect(store.openConflicts(boardId)).toEqual([]);
  });

  test("changes since an aged-out revision return every element, deleted ones included", () => {
    const store = openScratchStore();
    const { boardId, pageRev } = seedBoard(store);
    agedOutEdits(store, boardId, AGED_EDITS);
    agentEdit(store, boardId, [{ op: "remove", id: "e1" }]);
    const head = store.read(boardId);

    const answer = store.changesSince(boardId, pageRev);

    expect(answer.rev).toBe(head.rev);
    expect(answer.elements.map((element) => element.id).sort()).toEqual(head.elements.map((element) => element.id).sort());
    expect(findElement(answer.elements, "e1").isDeleted).toBe(true);
  });

  test("changes since a revision below 1 or above the head are still refused", () => {
    const store = openScratchStore();
    const { boardId } = seedBoard(store);
    const head = store.read(boardId).rev;

    expect(() => store.changesSince(boardId, 0)).toThrow(BoardRefusal);
    expect(() => store.changesSince(boardId, head + 1)).toThrow(BoardRefusal);
    expect(() => store.changesSince(boardId, 1.5)).toThrow(BoardRefusal);
  });
});
