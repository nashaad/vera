import { describe, expect, test } from "bun:test";
import { applyPatch } from "../core/patch";
import { mergeBoards } from "../core/merge";
import type { BoardElement } from "../core/types";
import { asText, findElement } from "./support";

function baseBoard(): BoardElement[] {
  return applyPatch([], [
    { op: "add", element: { type: "box", x: 0, y: 0, text: "Host" } },
    { op: "add", element: { type: "text", x: 300, y: 0, text: "note" } },
  ]).elements;
}

describe("mergeBoards", () => {
  test("a move on one side and a rename on the other both survive", () => {
    const base = baseBoard();
    const moved = applyPatch(base, [{ op: "change", id: "e1", set: { x: 200, y: 200 } }]).elements;
    const renamed = applyPatch(base, [{ op: "change", id: "e1", set: { text: "Vera host" } }]).elements;
    const { elements, conflicts } = mergeBoards(base, moved, renamed);
    expect(conflicts).toEqual([]);
    expect(findElement(elements, "e1").x).toBe(200);
    expect(asText(findElement(elements, "e1:label")).text ?? "").toBe("Vera host");
  });

  test("the same text changed differently on both sides is a conflict and head wins", () => {
    const base = baseBoard();
    const mine = applyPatch(base, [{ op: "change", id: "e1", set: { text: "Agent" } }]).elements;
    const head = applyPatch(base, [{ op: "change", id: "e1", set: { text: "Vera host" } }]).elements;
    const { elements, conflicts } = mergeBoards(base, mine, head);
    expect(conflicts).toHaveLength(1);
    expect(conflicts[0]).toMatchObject({ elementId: "e1:label", field: "text", kept: "Vera host" });
    expect(asText(findElement(elements, "e1:label")).text).toBe("Vera host");
  });

  test("a geometry-only change against a delete lets the delete win without a conflict", () => {
    const base = baseBoard();
    const moved = applyPatch(base, [{ op: "change", id: "e2", set: { x: 500 } }]).elements;
    const removed = applyPatch(base, [{ op: "remove", id: "e2" }]).elements;
    const { elements, conflicts } = mergeBoards(base, moved, removed);
    expect(conflicts).toEqual([]);
    expect(findElement(elements, "e2").isDeleted).toBe(true);
  });

  test("a free text edit against a delete is a conflict and the live text stays", () => {
    const base = baseBoard();
    const edited = applyPatch(base, [{ op: "change", id: "e2", set: { text: "changed" } }]).elements;
    const removed = applyPatch(base, [{ op: "remove", id: "e2" }]).elements;
    const { elements, conflicts } = mergeBoards(base, edited, removed);
    expect(conflicts).toHaveLength(1);
    expect(conflicts[0]).toMatchObject({ elementId: "e2", field: "deleted", mine: "live", kept: "deleted" });
    expect(findElement(elements, "e2").isDeleted).toBe(false);
  });

  test("an element added on one side only is kept", () => {
    const base = baseBoard();
    const added = applyPatch(base, [{ op: "add", element: { type: "box", text: "New" } }]).elements;
    const { elements, conflicts } = mergeBoards(base, added, base);
    expect(conflicts).toEqual([]);
    expect(elements.some((element) => element.id === "e3")).toBe(true);
  });
});
