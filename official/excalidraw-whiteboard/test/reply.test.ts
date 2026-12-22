import { afterAll, describe, expect, test } from "bun:test";
import { markDeleted } from "../core/create";
import { openBoardStore } from "../store";
import { removeScratchFiles, scratchPath } from "./scratch";
import { findElement } from "./support";

afterAll(removeScratchFiles);

describe("a save reply includes the elements the page just sent", () => {
  test("an element the store kept live is returned when the page names it", () => {
    const store = openBoardStore(scratchPath("reply-kept"));
    const boardId = store.create("Reply", "person");
    const seeded = store.patch(boardId, {
      baseRev: 1,
      author: "person",
      ops: [{ op: "add", element: { type: "box", x: 0, y: 0, text: "Host" } }],
    });
    const seededBoard = store.read(boardId);
    const box = findElement(seededBoard.elements, "e1");
    const label = findElement(seededBoard.elements, "e1:label");

    store.patch(boardId, {
      baseRev: seeded.rev,
      author: "agent",
      ops: [{ op: "change", id: "e1", set: { text: "Agent" } }],
    });
    store.save(boardId, {
      baseRev: seeded.rev,
      author: "page",
      changed: [markDeleted(box), markDeleted(label)],
    });

    const reply = store.changesSince(boardId, seeded.rev, ["e1", "e1:label"]);
    expect(reply.elements.find((element) => element.id === "e1")?.isDeleted).toBe(false);
    store.close();
  });

  test("without named ids the reply keeps only the elements changed since the revision", () => {
    const store = openBoardStore(scratchPath("reply-plain"));
    const boardId = store.create("Plain", "person");
    const seeded = store.patch(boardId, {
      baseRev: 1,
      author: "person",
      ops: [{ op: "add", element: { type: "box", x: 0, y: 0, text: "Host" } }],
    });
    store.patch(boardId, {
      baseRev: seeded.rev,
      author: "agent",
      ops: [{ op: "change", id: "e1", set: { text: "Agent" } }],
    });
    const reply = store.changesSince(boardId, seeded.rev);
    expect(reply.elements.map((element) => element.id)).toEqual(["e1:label"]);
    store.close();
  });
});

describe("one disagreement records one open conflict", () => {
  test("the same stale delete sent twice leaves one open conflict", () => {
    const store = openBoardStore(scratchPath("conflict-once"));
    const boardId = store.create("Once", "person");
    const seeded = store.patch(boardId, {
      baseRev: 1,
      author: "person",
      ops: [{ op: "add", element: { type: "box", x: 0, y: 0, text: "Host" } }],
    });
    const seededBoard = store.read(boardId);
    const box = markDeleted(findElement(seededBoard.elements, "e1"));
    const label = findElement(seededBoard.elements, "e1:label");

    store.patch(boardId, {
      baseRev: seeded.rev,
      author: "agent",
      ops: [{ op: "change", id: "e1", set: { text: "Agent" } }],
    });
    store.save(boardId, { baseRev: seeded.rev, author: "page", changed: [box, markDeleted(label)], key: "first" });
    store.save(boardId, { baseRev: seeded.rev, author: "page", changed: [box, markDeleted(label)], key: "second" });

    expect(store.openConflicts(boardId)).toHaveLength(1);
    store.close();
  });
});
