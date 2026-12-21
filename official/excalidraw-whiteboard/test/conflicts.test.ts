import { afterAll, describe, expect, test } from "bun:test";
import { openBoardStore, type BoardStore } from "../store";
import type { BoardElement } from "../core/types";
import { isLabelElement } from "../core/create";
import { removeScratchFiles, scratchPath } from "./scratch";
import { findElement } from "./support";

afterAll(removeScratchFiles);

type Case = { store: BoardStore; boardId: string; boxId: string };

function openBoard(name: string): Case & { rev: number } {
  const store = openBoardStore(scratchPath(name));
  const boardId = store.create("Conflicts", "person");
  const seeded = store.patch(boardId, {
    baseRev: 1,
    author: "person",
    ops: [{ op: "add", element: { type: "box", x: 0, y: 0, text: "Host" } }],
  });
  return { store, boardId, boxId: seeded.createdIds[0], rev: seeded.rev };
}

function liveLabel(elements: readonly BoardElement[], boxId: string): BoardElement | undefined {
  return elements.find((element) => isLabelElement(element) && element.containerId === boxId && !element.isDeleted);
}

// Head renames the label, mine (the second writer) deletes the box.
function deletedOnMine(name: string): Case & { conflictCount: number; author: string } {
  const board = openBoard(name);
  board.store.patch(board.boardId, {
    baseRev: board.rev,
    author: "vera",
    ops: [{ op: "change", id: board.boxId, set: { text: "Vera host" } }],
  });
  const result = board.store.patch(board.boardId, {
    baseRev: board.rev,
    author: "person",
    ops: [{ op: "remove", id: board.boxId }],
  });
  return { ...board, conflictCount: result.conflicts.length, author: "person" };
}

// Head deletes the box, mine (the second writer) renames the label.
function deletedOnHead(name: string): Case & { conflictCount: number; author: string } {
  const board = openBoard(name);
  board.store.patch(board.boardId, {
    baseRev: board.rev,
    author: "person",
    ops: [{ op: "remove", id: board.boxId }],
  });
  const result = board.store.patch(board.boardId, {
    baseRev: board.rev,
    author: "vera",
    ops: [{ op: "change", id: board.boxId, set: { text: "Vera host" } }],
  });
  return { ...board, conflictCount: result.conflicts.length, author: "vera" };
}

describe("a box deleted on one side and its label renamed on the other", () => {
  test("deleted on mine: one deleted conflict on the box, box and label stay", () => {
    const board = deletedOnMine("deleted-on-mine");
    expect(board.conflictCount).toBe(1);
    const [conflict] = board.store.openConflicts(board.boardId);
    expect(conflict).toMatchObject({ elementId: board.boxId, field: "deleted", mine: "deleted", kept: "live" });
    expect(conflict.author).toBe("person");
    const elements = board.store.read(board.boardId).elements;
    expect(findElement(elements, board.boxId).isDeleted).toBe(false);
    expect(liveLabel(elements, board.boxId)?.id).toBeDefined();
    board.store.close();
  });

  test("deleted on head: one deleted conflict on the box, box and label stay", () => {
    const board = deletedOnHead("deleted-on-head");
    expect(board.conflictCount).toBe(1);
    const [conflict] = board.store.openConflicts(board.boardId);
    expect(conflict).toMatchObject({ elementId: board.boxId, field: "deleted", mine: "live", kept: "deleted" });
    expect(conflict.author).toBe("vera");
    const elements = board.store.read(board.boardId).elements;
    expect(findElement(elements, board.boxId).isDeleted).toBe(false);
    expect(liveLabel(elements, board.boxId)).toBeDefined();
    board.store.close();
  });

  test("deleted on mine, resolved mine: the box and its label are deleted", () => {
    const board = deletedOnMine("mine-mine");
    const [conflict] = board.store.openConflicts(board.boardId);
    board.store.resolveConflict(conflict.id, "mine", "person");
    const elements = board.store.read(board.boardId).elements;
    expect(findElement(elements, board.boxId).isDeleted).toBe(true);
    expect(liveLabel(elements, board.boxId)).toBeUndefined();
    board.store.close();
  });

  test("deleted on mine, resolved kept: the box comes back with the renamed label", () => {
    const board = deletedOnMine("mine-kept");
    const [conflict] = board.store.openConflicts(board.boardId);
    board.store.resolveConflict(conflict.id, "kept", "person");
    const elements = board.store.read(board.boardId).elements;
    expect(findElement(elements, board.boxId).isDeleted).toBe(false);
    expect(liveLabel(elements, board.boxId)?.type).toBe("text");
    board.store.close();
  });

  test("deleted on head, resolved mine: the renamed box comes back", () => {
    const board = deletedOnHead("head-mine");
    const [conflict] = board.store.openConflicts(board.boardId);
    board.store.resolveConflict(conflict.id, "mine", "person");
    const elements = board.store.read(board.boardId).elements;
    expect(findElement(elements, board.boxId).isDeleted).toBe(false);
    expect(board.store.openConflicts(board.boardId)).toEqual([]);
    board.store.close();
  });

  test("deleted on head, resolved kept: the box and its label are deleted", () => {
    const board = deletedOnHead("head-kept");
    const [conflict] = board.store.openConflicts(board.boardId);
    board.store.resolveConflict(conflict.id, "kept", "person");
    const elements = board.store.read(board.boardId).elements;
    expect(findElement(elements, board.boxId).isDeleted).toBe(true);
    expect(liveLabel(elements, board.boxId)).toBeUndefined();
    board.store.close();
  });
});
