import { describe, expect, test } from "bun:test";
import { markDeleted } from "../core/create";
import { applyPatch } from "../core/patch";
import { mergeBoards } from "../core/merge";
import type { BoardElement } from "../core/types";
import { findElement } from "./support";
import { handArrow } from "./fixtures";

function deletedAll(elements: readonly BoardElement[]): BoardElement[] {
  return elements.map((element) => markDeleted(element));
}

function boxBoard(): BoardElement[] {
  return applyPatch([], [{ op: "add", element: { type: "box", x: 0, y: 0, text: "Host" } }]).elements;
}

function arrowBoard(): BoardElement[] {
  return [handArrow({ id: "a1", x: 0, y: 0, points: [[0, 0], [100, 0]], position: 0 })];
}

describe("restoring a deleted element", () => {
  test("deleted in base and head, live on mine: the restore wins with no conflict", () => {
    const base = deletedAll(boxBoard());
    const restored = boxBoard();
    const { elements, conflicts } = mergeBoards(base, restored, base);
    expect(conflicts).toEqual([]);
    expect(findElement(elements, "e1").isDeleted).toBe(false);
    expect(findElement(elements, "e1:label").isDeleted).toBe(false);
  });

  test("deleted in base and mine, live on head: the restore wins with no conflict", () => {
    const base = deletedAll(boxBoard());
    const restored = boxBoard();
    const { elements, conflicts } = mergeBoards(base, base, restored);
    expect(conflicts).toEqual([]);
    expect(findElement(elements, "e1").isDeleted).toBe(false);
    expect(findElement(elements, "e1:label").isDeleted).toBe(false);
  });

  test("an arrow restored on mine with no conflict", () => {
    const base = deletedAll(arrowBoard());
    const { elements, conflicts } = mergeBoards(base, arrowBoard(), base);
    expect(conflicts).toEqual([]);
    expect(findElement(elements, "a1").isDeleted).toBe(false);
  });

  test("an arrow restored on head with no conflict", () => {
    const base = deletedAll(arrowBoard());
    const { elements, conflicts } = mergeBoards(base, base, arrowBoard());
    expect(conflicts).toEqual([]);
    expect(findElement(elements, "a1").isDeleted).toBe(false);
  });
});
