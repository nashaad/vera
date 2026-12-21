import { expect, test } from "bun:test";
import type { BoardElement } from "../core/types";
import { BoardSession } from "../core/session";
import { applyPatch } from "../core/patch";

const nobody: ReadonlySet<string> = new Set();

function boxes(): BoardElement[] {
  return applyPatch([], [
    { op: "add", element: { id: "a", type: "box", x: 0, y: 0, text: "A" } },
    { op: "add", element: { id: "b", type: "box", x: 400, y: 0, text: "B" } },
  ]).elements;
}

// Excalidraw moves an element by changing the object it already holds.
function moveInPlace(scene: readonly BoardElement[], id: string, x: number): void {
  const element = scene.find((item) => item.id === id) as { x: number };
  element.x = x;
}

function sentIds(session: BoardSession, scene: readonly BoardElement[]): string[] {
  return session.outgoing(scene, nobody).flatMap((batch) => batch.changed.map((element) => element.id));
}

test("an element loaded with the board is sent after it moves in place", () => {
  const loaded = boxes();
  const session = new BoardSession({ rev: 1, elements: loaded });
  moveInPlace(loaded, "a", 50);
  expect(sentIds(session, loaded)).toEqual(["a"]);
});

test("an element received from the store is sent after it moves in place", () => {
  const session = new BoardSession({ rev: 1, elements: boxes() });
  const remote = applyPatch(boxes(), [{ op: "change", id: "b", set: { x: 500 } }]).elements;
  const scene = session.receive({ rev: 2, elements: remote }, boxes(), nobody);
  moveInPlace(scene, "a", 50);
  moveInPlace(scene, "b", 550);
  expect(sentIds(session, scene).sort()).toEqual(["a", "b"]);
});

test("a saved element is sent again after it moves in place", () => {
  const scene = boxes();
  const session = new BoardSession({ rev: 1, elements: boxes() });
  moveInPlace(scene, "a", 50);
  const [batch] = session.outgoing(scene, nobody);
  session.sent(batch);
  moveInPlace(scene, "a", 90);
  expect(sentIds(session, scene)).toEqual(["a"]);
});

test("a batch waiting for its answer keeps the values it was sent with", () => {
  const scene = boxes();
  const session = new BoardSession({ rev: 1, elements: boxes() });
  moveInPlace(scene, "a", 50);
  const [batch] = session.outgoing(scene, nobody);
  moveInPlace(scene, "a", 90);
  expect(batch.changed[0].x).toBe(50);
});
