import { describe, expect, test } from "bun:test";
import { applyPatch } from "../core/patch";
import type { BoardElement, Op } from "../core/types";
import { findElement } from "./support";

const GAP = 80;

function boxAt(id: string, x: number, y: number): Op {
  return { op: "add", element: { id, type: "box", x, y, width: 200, height: 100 } };
}

function boxWithoutPlace(id: string): Op {
  return { op: "add", element: { id, type: "box" } };
}

function overlaps(a: BoardElement, b: BoardElement): boolean {
  return a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;
}

describe("shapes added without a position", () => {
  test("three boxes added in one patch sit in a row with 80 pixel gaps and do not overlap", () => {
    const { elements } = applyPatch([], [boxWithoutPlace("a"), boxWithoutPlace("b"), boxWithoutPlace("c")]);
    const [first, second, third] = ["a", "b", "c"].map((id) => findElement(elements, id));

    expect([first.x, second.x, third.x]).toEqual([0, 200 + GAP, 2 * (200 + GAP)]);
    expect([first.y, second.y, third.y]).toEqual([0, 0, 0]);
    expect(overlaps(first, second)).toBe(false);
    expect(overlaps(second, third)).toBe(false);
    expect(overlaps(first, third)).toBe(false);
  });

  test("a box added to a drawing with content lands to the right of it, level with the rightmost top", () => {
    const base = applyPatch([], [boxAt("e1", 100, 50)]).elements;
    const { elements } = applyPatch(base, [boxWithoutPlace("e2")]);

    const added = findElement(elements, "e2");
    expect(added.x).toBe(100 + 200 + GAP);
    expect(added.y).toBe(50);
  });

  test("a text added without a position goes to the right of the boxes", () => {
    const base = applyPatch([], [boxAt("e1", 0, 0)]).elements;
    const { elements } = applyPatch(base, [{ op: "add", element: { id: "t1", type: "text", text: "Hi" } }]);

    expect(findElement(elements, "t1").x).toBe(200 + GAP);
    expect(findElement(elements, "t1").y).toBe(0);
  });

  test("with an old base, a new box does not land on a shape added since in head", () => {
    const base = applyPatch([], [boxAt("e1", 0, 0)]).elements;
    const head = applyPatch(base, [boxAt("e2", 300, 0)]).elements;
    const { elements } = applyPatch(base, [boxWithoutPlace("e3")], head);

    const added = findElement(elements, "e3");
    expect(added.x).toBe(300 + 200 + GAP);
    expect(overlaps(added, findElement(head, "e2"))).toBe(false);
  });

  test("with only x given, y stays 0", () => {
    const { elements } = applyPatch([], [{ op: "add", element: { id: "e1", type: "box", x: 500 } }]);

    expect(findElement(elements, "e1").x).toBe(500);
    expect(findElement(elements, "e1").y).toBe(0);
  });
});
