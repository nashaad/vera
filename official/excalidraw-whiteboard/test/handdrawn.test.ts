import { describe, expect, test } from "bun:test";
import { applyPatch } from "../core/patch";
import { mergeBoards } from "../core/merge";
import { settle } from "../core/arrows";
import type { BoardElement } from "../core/types";
import { handArrow, handBox, handLabel, indexAt } from "./fixtures";
import { arrowEnds, asArrow, asText, distanceToOutline, findElement, liveElements } from "./support";

function live(elements: readonly BoardElement[]): BoardElement[] {
  return liveElements(elements);
}

describe("hand-drawn arrows", () => {
  test("a free arrow with no bindings survives settle as drawn", () => {
    const arrow = handArrow({ id: "free", x: 10, y: 10, points: [[0, 0], [120, 30]], position: 0 });
    const result = settle([arrow]);
    expect(findElement(result, "free").isDeleted).toBe(false);
    expect(asArrow(findElement(result, "free")).points).toEqual(asArrow(arrow).points);
  });

  test("an arrow attached at one end survives settle and keeps its geometry", () => {
    const box = handBox("a", 0, 0, 200, 100, 0);
    const arrow = handArrow({ id: "half", x: 204, y: 30, points: [[0, 0], [150, 37]], startId: "a", position: 1 });
    const result = settle([box, arrow]);
    expect(findElement(result, "half").isDeleted).toBe(false);
    expect(asArrow(findElement(result, "half")).x).toBe(204);
  });

  test("a drawn arrow stays as drawn when its box is dragged, and an agent move recomputes it", () => {
    const base = [
      handBox("a", 0, 0, 200, 100, 0),
      handBox("b", 400, 0, 200, 100, 1),
      handArrow({ id: "arr", x: 204, y: 30, points: [[0, 0], [150, 37]], startId: "a", endId: "b", position: 2 }),
    ];
    const dragged = base.map((element) => {
      if (element.id === "a") return { ...element, x: 50 } as BoardElement;
      if (element.id === "arr") return { ...element, x: 254 } as BoardElement;
      return element;
    });
    const merged = mergeBoards(base, dragged, base).elements;
    const drawn = asArrow(findElement(merged, "arr"));
    expect(drawn.x).toBe(254);
    expect(drawn.y).toBe(30);
    expect(drawn.points).toEqual(asArrow(base[2]).points);

    const moved = applyPatch(merged, [{ op: "change", id: "a", set: { x: 80 } }]).elements;
    const recomputed = asArrow(findElement(moved, "arr"));
    expect(recomputed.x).not.toBe(254);
    const [start] = arrowEnds(recomputed);
    expect(distanceToOutline(findElement(moved, "a"), start)).toBeCloseTo(4, 0);
  });

  test("a three-point arrow is not re-routed when a bound box moves", () => {
    const base = [
      handBox("a", 0, 0, 200, 100, 0),
      handBox("b", 400, 0, 200, 100, 1),
      handArrow({ id: "tri", x: 204, y: 30, points: [[0, 0], [60, 10], [150, 37]], startId: "a", endId: "b", boardRoute: "stale", position: 2 }),
    ];
    const after = findElement(applyPatch(base, [{ op: "change", id: "a", set: { x: 80 } }]).elements, "tri");
    expect(asArrow(after).x).toBe(204);
    expect(asArrow(after).points).toEqual(asArrow(base[2]).points);
  });

  test("an elbowed arrow is not re-routed when a bound box moves", () => {
    const base = [
      handBox("a", 0, 0, 200, 100, 0),
      handBox("b", 400, 0, 200, 100, 1),
      handArrow({ id: "elb", x: 204, y: 30, points: [[0, 0], [150, 37]], startId: "a", endId: "b", elbowed: true, boardRoute: "stale", position: 2 }),
    ];
    const after = findElement(applyPatch(base, [{ op: "change", id: "a", set: { x: 80 } }]).elements, "elb");
    expect(asArrow(after).x).toBe(204);
    expect(asArrow(after).points).toEqual(asArrow(base[2]).points);
  });

  test("a re-anchored arrow takes its width and height from its points", () => {
    const boxes = applyPatch([], [
      { op: "add", element: { type: "box", x: 0, y: 0 } },
      { op: "add", element: { type: "box", x: 400, y: 0 } },
      { op: "add", element: { type: "arrow", from: "e1", to: "e2" } },
    ]).elements;
    const after = applyPatch(boxes, [
      { op: "remove", id: "e2" },
      { op: "change", id: "e1", set: { x: 120, y: -80 } },
    ]).elements;
    const arrow = asArrow(findElement(after, "e3"));
    expect(arrow.endBinding).toBeNull();
    expect(arrow.width).toBeCloseTo(Math.abs(arrow.points[1][0]), 6);
    expect(arrow.height).toBeCloseTo(Math.abs(arrow.points[1][1]), 6);
  });

  test("an arrow with a label keeps the label while live and loses it with the arrow", () => {
    const arrow = handArrow({ id: "arr", x: 0, y: 0, points: [[0, 0], [100, 0]], position: 0 });
    const label = handLabel({ id: "arr-text", containerId: "arr", text: "uses", x: 40, y: -10, position: 1 });
    const kept = settle([arrow, label]);
    expect(findElement(kept, "arr-text").isDeleted).toBe(false);
    const removed = settle([{ ...arrow, isDeleted: true } as BoardElement, label]);
    expect(findElement(removed, "arr-text").isDeleted).toBe(true);
  });
});

describe("labels", () => {
  test("a left-aligned label keeps its place when its box moves, a centred label follows the centre", () => {
    const base = [
      handBox("a", 0, 0, 200, 100, 0),
      handLabel({ id: "a-text", containerId: "a", text: "left", x: 10, y: 10, align: "left", position: 1 }),
      handBox("b", 400, 0, 200, 100, 2),
      handLabel({ id: "b-text", containerId: "b", text: "centre", x: 430, y: 40, position: 3 }),
    ];
    const moved = applyPatch(base, [
      { op: "change", id: "a", set: { x: 100 } },
      { op: "change", id: "b", set: { width: 300 } },
    ]).elements;
    expect(asText(findElement(moved, "a-text")).x).toBe(110);
    const centred = asText(findElement(moved, "b-text"));
    expect(centred.x).toBeCloseTo(400 + (300 - centred.width) / 2, 6);
  });

  test("a label with a random id is found by its container on rename, move and remove", () => {
    const base = [
      handBox("box", 0, 0, 200, 100, 0),
      handLabel({ id: "lbl-7", containerId: "box", text: "Host", x: 78, y: 37, position: 1 }),
    ];
    const renamed = applyPatch(base, [{ op: "change", id: "box", set: { text: "New" } }]).elements;
    const labels = live(renamed).filter((element) => element.type === "text");
    expect(labels.map((element) => element.id)).toEqual(["lbl-7"]);
    expect(asText(labels[0]).text).toBe("New");

    const removed = applyPatch(base, [{ op: "remove", id: "box" }]).elements;
    expect(findElement(removed, "lbl-7").isDeleted).toBe(true);
  });

  test("an element with a missing index gets a new key at the end", () => {
    const first = handBox("a", 0, 0, 200, 100, 0);
    const second = { ...handBox("b", 300, 0, 200, 100, 1), index: null } as unknown as BoardElement;
    const result = settle([second, first]);
    const keyB = findElement(result, "b").index;
    expect(typeof keyB).toBe("string");
    expect(result.map((element) => element.id)).toEqual(["a", "b"]);
    expect(indexAt(0) < (keyB as string)).toBe(true);
  });

  test("two writers each add a label to the same box: the stored label stays and the other text is a conflict", () => {
    const base = [handBox("a", 0, 0, 200, 100, 0)];
    const mine = applyPatch(base, [{ op: "change", id: "a", set: { text: "Mine" } }]).elements;
    const head = applyPatch(base, [{ op: "change", id: "a", set: { text: "Head" } }]).elements;
    const result = mergeBoards(base, mine, head);
    const labels = live(result.elements).filter((element) => element.type === "text");
    expect(labels.map((element) => asText(element).text)).toEqual(["Head"]);
    expect(result.conflicts).toHaveLength(1);
    expect(result.conflicts[0]).toMatchObject({ elementId: "a:label", field: "text", mine: "Mine", kept: "Head" });
  });
});
