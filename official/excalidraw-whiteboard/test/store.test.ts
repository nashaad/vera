import { afterAll, describe, expect, test } from "bun:test";
import { existsSync, rmSync } from "node:fs";
import { join } from "node:path";
import { openBoardStore } from "../store";
import { BoardRefusal, type Op } from "../core/types";
import { asText, findElement } from "./support";

const OUT_DIR = join(import.meta.dir, "..", "out");
const openedPaths: string[] = [];

function scratchPath(name: string): string {
  const path = join(OUT_DIR, `test-${name}-${crypto.randomUUID()}.sqlite`);
  openedPaths.push(path);
  return path;
}

afterAll(() => {
  for (const path of openedPaths) {
    for (const suffix of ["", "-wal", "-shm"]) {
      if (existsSync(path + suffix)) {
        rmSync(path + suffix);
      }
    }
  }
});

function boxWithLabel(): Op[] {
  return [{ op: "add", element: { type: "box", x: 0, y: 0, text: "Host" } }];
}

function refusal(run: () => unknown): string {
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

describe("board store", () => {
  test("a board survives close and reopen in a real file", () => {
    const path = scratchPath("reopen");
    const first = openBoardStore(path);
    const id = first.create("Planning", "person");
    const written = first.patch(id, { baseRev: 1, author: "person", ops: boxWithLabel() });
    first.close();

    const second = openBoardStore(path);
    const board = second.read(id);
    second.close();
    expect(board.title).toBe("Planning");
    expect(board.rev).toBe(written.rev);
    expect(findElement(board.elements, "e1").type).toBe("rectangle");
    expect(asText(findElement(board.elements, "e1:label")).text).toBe("Host");
  });

  test("readAt rebuilds an earlier revision", () => {
    const store = openBoardStore(scratchPath("history"));
    const id = store.create("History", "person");
    store.patch(id, { baseRev: 1, author: "person", ops: boxWithLabel() });
    store.patch(id, { baseRev: 2, author: "person", ops: [{ op: "change", id: "e1", set: { x: 90 } }] });
    expect(findElement(store.readAt(id, 2).elements, "e1").x).toBe(0);
    expect(findElement(store.read(id).elements, "e1").x).toBe(90);
    store.close();
  });

  test("a write with no change adds no revision", () => {
    const store = openBoardStore(scratchPath("noop"));
    const id = store.create("Noop", "person");
    const before = store.read(id).rev;
    const result = store.save(id, { baseRev: before, author: "person", changed: [] });
    expect(result.rev).toBe(before);
    expect(store.changesSince(id, before).rev).toBe(before);
    store.close();
  });

  test("changesSince returns only elements that moved after the given revision", () => {
    const store = openBoardStore(scratchPath("changes"));
    const id = store.create("Changes", "person");
    store.patch(id, { baseRev: 1, author: "person", ops: boxWithLabel() });
    const after = store.read(id).rev;
    store.patch(id, { baseRev: after, author: "person", ops: [{ op: "change", id: "e1", set: { y: 40 } }] });
    const changed = store.changesSince(id, after).elements.map((element) => element.id);
    expect(changed).toEqual(expect.arrayContaining(["e1", "e1:label"]));
    store.close();
  });

  test("a stale writer on a different element merges without conflict", () => {
    const store = openBoardStore(scratchPath("stale-ok"));
    const id = store.create("Stale", "person");
    store.patch(id, { baseRev: 1, author: "person", ops: boxWithLabel() });
    store.patch(id, { baseRev: 1, author: "person", ops: [{ op: "add", element: { type: "ellipse" } }] });
    const board = store.read(id);
    expect(findElement(board.elements, "e1").type).toBe("rectangle");
    expect(findElement(board.elements, "e2").type).toBe("ellipse");
    store.close();
  });

  test("two writers renaming one label open a conflict that resolves to mine", () => {
    const store = openBoardStore(scratchPath("conflict"));
    const id = store.create("Conflict", "person");
    store.patch(id, { baseRev: 1, author: "person", ops: boxWithLabel() });
    store.patch(id, { baseRev: 2, author: "vera", ops: [{ op: "change", id: "e1", set: { text: "Vera host" } }] });
    const result = store.patch(id, { baseRev: 2, author: "person", ops: [{ op: "change", id: "e1", set: { text: "Mine" } }] });
    expect(result.conflicts).toHaveLength(1);
    const [conflict] = store.openConflicts(id);
    expect(conflict).toMatchObject({ elementId: "e1:label", field: "text", kept: "Vera host", mine: "Mine" });
    store.resolveConflict(conflict.id, "mine", "person");
    expect(store.openConflicts(id)).toEqual([]);
    expect(asText(findElement(store.read(id).elements, "e1:label")).text).toBe("Mine");
    store.close();
  });

  test("resolving a conflict twice is refused", () => {
    const store = openBoardStore(scratchPath("twice"));
    const id = store.create("Twice", "person");
    store.patch(id, { baseRev: 1, author: "person", ops: boxWithLabel() });
    store.patch(id, { baseRev: 2, author: "vera", ops: [{ op: "change", id: "e1", set: { text: "A" } }] });
    store.patch(id, { baseRev: 2, author: "person", ops: [{ op: "change", id: "e1", set: { text: "B" } }] });
    const [conflict] = store.openConflicts(id);
    store.resolveConflict(conflict.id, "kept", "person");
    expect(refusal(() => store.resolveConflict(conflict.id, "mine", "person"))).toBe("conflict_closed");
    expect(refusal(() => store.resolveConflict(999999, "mine", "person"))).toBe("unknown_conflict");
    store.close();
  });

  test("a base revision from the future or before retained history is refused", () => {
    const store = openBoardStore(scratchPath("base"));
    const id = store.create("Base", "person");
    const future = store.read(id).rev + 5;
    expect(refusal(() => store.patch(id, { baseRev: future, author: "person", ops: boxWithLabel() }))).toBe(
      "invalid_base_revision",
    );
    expect(refusal(() => store.patch(id, { baseRev: 0, author: "person", ops: boxWithLabel() }))).toBe(
      "invalid_base_revision",
    );
    store.close();
  });
});
