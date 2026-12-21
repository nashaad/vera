import { expect, test } from "bun:test";
import { applyPatch } from "../core/patch";
import { markDeleted } from "../core/create";
import { BoardSession } from "../core/session";
import type { BoardElement } from "../core/types";

test("a held shape takes the stored version once it is free, even if later replies leave it out", () => {
  const start = applyPatch([], [{ op: "add", element: { id: "e1", type: "box", x: 0, y: 0, width: 200, height: 100 } }], []).elements;
  const session = new BoardSession({ rev: 1, elements: start });
  const moved = start.map((element) => ({ ...element, x: 50 }) as BoardElement);
  const removedInStore = start.map((element) => markDeleted(element));

  const [batch] = session.outgoing(moved, new Set());
  session.sent(batch);
  const whileBusy = session.receive({ rev: 2, elements: removedInStore }, moved, new Set(["e1"]));
  expect(whileBusy.find((element) => element.id === "e1")?.isDeleted).toBe(false);

  const whenFree = session.receive({ rev: 2, elements: [] }, whileBusy, new Set());
  expect(whenFree.find((element) => element.id === "e1")?.isDeleted).toBe(true);
  expect(session.held.size).toBe(0);
});
