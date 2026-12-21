import { describe, expect, test } from "bun:test";
import { applyPatch } from "../core/patch";
import { BoardRefusal, type Op } from "../core/types";
import { arrowEnds, asArrow, asText, distanceToOutline, findElement, liveElements } from "./support";

function twoBoxesWithArrow() {
  return applyPatch([], [
    { op: "add", element: { type: "box", x: 0, y: 0, text: "Host" } },
    { op: "add", element: { type: "box", x: 400, y: 0, text: "Agent" } },
    { op: "add", element: { type: "arrow", from: "e1", to: "e2" } },
  ]);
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

describe("applyPatch: shapes and labels", () => {
  test("boxes get default size, fill and a centred label with an estimated size", () => {
    const { elements, createdIds } = twoBoxesWithArrow();
    expect(createdIds).toEqual(["e1", "e2", "e3"]);
    const box = findElement(elements, "e1");
    expect(box.type).toBe("rectangle");
    expect([box.width, box.height]).toEqual([200, 100]);
    const label = findElement(elements, "e1:label");
    expect(label.type).toBe("text");
    expect(asText(label).containerId).toBe("e1");
    expect(label.width).toBeCloseTo(4 * 0.55 * 20);
    expect(label.height).toBeCloseTo(1 * 20 * 1.25);
    expect(label.x).toBeCloseTo(0 + (200 - 44) / 2);
    expect(label.y).toBeCloseTo(0 + (100 - 25) / 2);
  });

  test("color sets the background and solid fill", () => {
    const { elements } = applyPatch([], [{ op: "add", element: { type: "ellipse", color: "#ffec99" } }]);
    const shape = findElement(elements, "e1");
    expect(shape.type).toBe("ellipse");
    expect(shape.backgroundColor).toBe("#ffec99");
    expect(shape.fillStyle).toBe("solid");
  });

  test("ids continue above the highest existing e-number", () => {
    const first = applyPatch([], [
      { op: "add", element: { id: "e5", type: "box" } },
      { op: "add", element: { id: "note", type: "text", text: "hi" } },
    ]);
    const next = applyPatch(first.elements, [{ op: "add", element: { type: "box" } }]);
    expect(next.createdIds).toEqual(["e6"]);
  });
});

describe("applyPatch: arrows", () => {
  test("arrow ends sit 4 outside each outline on the centre line and bindings agree", () => {
    const { elements } = twoBoxesWithArrow();
    const arrow = findElement(elements, "e3");
    const [start, end] = arrowEnds(arrow);
    expect(start.x).toBeCloseTo(204, 6);
    expect(start.y).toBeCloseTo(50, 6);
    expect(end.x).toBeCloseTo(396, 6);
    expect(end.y).toBeCloseTo(50, 6);
    expect(asArrow(arrow).startBinding).toEqual({ elementId: "e1", focus: 0, gap: 4 });
    expect(asArrow(arrow).endBinding).toEqual({ elementId: "e2", focus: 0, gap: 4 });
    expect(findElement(elements, "e1").boundElements).toContainEqual({ id: "e3", type: "arrow" });
    expect(findElement(elements, "e2").boundElements).toContainEqual({ id: "e3", type: "arrow" });
  });

  test("moving a box moves its label by the same amount and the arrow end follows", () => {
    const before = twoBoxesWithArrow();
    const labelBefore = findElement(before.elements, "e1:label");
    const { elements } = applyPatch(before.elements, [{ op: "change", id: "e1", set: { x: 50, y: 30 } }]);
    const labelAfter = findElement(elements, "e1:label");
    expect(labelAfter.x - labelBefore.x).toBeCloseTo(50, 6);
    expect(labelAfter.y - labelBefore.y).toBeCloseTo(30, 6);
    const [start] = arrowEnds(findElement(elements, "e3"));
    expect(distanceToOutline(findElement(elements, "e1"), start)).toBeCloseTo(4, 1);
  });

  test("removing a box keeps its arrow and clears the dead binding", () => {
    const { elements } = applyPatch(twoBoxesWithArrow().elements, [{ op: "remove", id: "e1" }]);
    const arrow = findElement(elements, "e3");
    expect(arrow.isDeleted).toBe(false);
    expect(asArrow(arrow).startBinding).toBeNull();
    expect(asArrow(arrow).endBinding).toEqual({ elementId: "e2", focus: 0, gap: 4 });
    expect(findElement(elements, "e1").isDeleted).toBe(true);
    expect(findElement(elements, "e1:label").isDeleted).toBe(true);
    expect(findElement(elements, "e2").boundElements).toContainEqual({ id: "e3", type: "arrow" });
  });

  test("an arrow that loses an end before it was ever routed is removed", () => {
    const base = applyPatch([], [
      { op: "add", element: { type: "box", x: 0, y: 0 } },
      { op: "add", element: { type: "box", x: 400, y: 0 } },
    ]).elements;
    const { elements } = applyPatch(base, [
      { op: "add", element: { type: "arrow", from: "e1", to: "e2" } },
      { op: "remove", id: "e2" },
    ]);
    expect(findElement(elements, "e3").isDeleted).toBe(true);
  });

  test("a routed arrow keeps its surviving end on the outline when the other end is removed", () => {
    const { elements } = applyPatch(twoBoxesWithArrow().elements, [
      { op: "remove", id: "e2" },
      { op: "change", id: "e1", set: { x: 120, y: -80 } },
    ]);
    const arrow = asArrow(findElement(elements, "e3"));
    expect(arrow.endBinding).toBeNull();
    const [start] = arrowEnds(arrow);
    expect(distanceToOutline(findElement(elements, "e1"), start)).toBeCloseTo(4, 0);
  });

  test("an arrow with missing endpoints is refused", () => {
    const base = twoBoxesWithArrow().elements;
    expect(refusalCode(() => applyPatch(base, [{ op: "add", element: { type: "arrow", from: "e1" } }]))).toBe(
      "missing_endpoint",
    );
  });
});

describe("applyPatch: refusals", () => {
  test("one bad op in a patch changes nothing and leaves the input untouched", () => {
    const base = twoBoxesWithArrow().elements;
    const snapshot = JSON.stringify(base);
    const ops: Op[] = [
      { op: "change", id: "e1", set: { x: 999 } },
      { op: "change", id: "missing", set: { x: 1 } },
    ];
    expect(refusalCode(() => applyPatch(base, ops))).toBe("unknown_element");
    expect(JSON.stringify(base)).toBe(snapshot);
  });

  test("duplicate ids, removed ids and oversized patches are refused", () => {
    const base = twoBoxesWithArrow().elements;
    expect(refusalCode(() => applyPatch(base, [{ op: "add", element: { id: "e1", type: "box" } }]))).toBe(
      "duplicate_id",
    );
    expect(refusalCode(() => applyPatch(base, [{ op: "remove", id: "e1" }, { op: "remove", id: "e1" }]))).toBe(
      "unknown_element",
    );
    const many: Op[] = Array.from({ length: 201 }, () => ({ op: "add", element: { type: "box" } }));
    expect(refusalCode(() => applyPatch([], many))).toBe("too_many_ops");
  });

  test("a change to an arrow is refused", () => {
    const base = twoBoxesWithArrow().elements;
    expect(refusalCode(() => applyPatch(base, [{ op: "change", id: "e3", set: { x: 1 } }]))).toBe("bad_target");
  });

  test("the live element count is capped", () => {
    const ops: Op[] = Array.from({ length: 200 }, () => ({ op: "add", element: { type: "text", text: "x" } }));
    let elements = [] as ReturnType<typeof applyPatch>["elements"];
    for (let round = 0; round < 15; round += 1) {
      elements = applyPatch(elements, ops).elements;
    }
    expect(liveElements(elements).length).toBe(3000);
    expect(refusalCode(() => applyPatch(elements, [{ op: "add", element: { type: "text", text: "x" } }]))).toBe(
      "board_full",
    );
  });
});

describe("applyPatch: op checks", () => {
  const cases: [string, unknown][] = [
    ["unknown op", { op: "move", id: "e1" }],
    ["unknown type", { op: "add", element: { type: "hexagon" } }],
    ["unknown add field", { op: "add", element: { type: "box", colour: "red" } }],
    ["unknown change field", { op: "change", id: "e1", set: { angle: 3 } }],
    ["non-finite x", { op: "add", element: { type: "box", x: Number.NaN } }],
    ["zero width", { op: "add", element: { type: "box", width: 0 } }],
    ["negative height", { op: "add", element: { type: "box", height: -4 } }],
    ["null element", { op: "add", element: null }],
  ];
  for (const [name, badOp] of cases) {
    test(`${name} is refused with bad_op and the op position`, () => {
      const ops = [{ op: "add", element: { type: "box" } }, badOp] as never;
      expect(refusalCode(() => applyPatch([], ops))).toBe("bad_op");
      try {
        applyPatch([], ops);
      } catch (error) {
        expect((error as Error).message).toContain("op 2");
      }
    });
  }
});
