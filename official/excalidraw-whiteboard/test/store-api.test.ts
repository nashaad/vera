import { afterAll, describe, expect, test } from "bun:test";
import { openBoardStore } from "../store";
import { BoardRefusal } from "../core/types";
import { removeScratchFiles, scratchPath } from "./scratch";
import { findElement } from "./support";

afterAll(removeScratchFiles);

describe("store list and save keys", () => {
  test("list returns id, title and rev for every board", () => {
    const store = openBoardStore(scratchPath("list"));
    const first = store.create("First", "person");
    Bun.sleepSync(3);
    const second = store.create("Second", "vera");
    const summaries = store.list(200).boards;
    expect(summaries.map((summary) => [summary.id, summary.title, summary.rev, summary.created_by, summary.starred])).toEqual([
      [second, "Second", 1, "vera", 0],
      [first, "First", 1, "person", 0],
    ]);
    store.close();
  });

  test("a save repeated with the same key changes nothing and records no second conflict", () => {
    const store = openBoardStore(scratchPath("key-conflict"));
    const boardId = store.create("Keys", "person");
    const seeded = store.patch(boardId, {
      baseRev: 1,
      author: "person",
      ops: [{ op: "add", element: { type: "box", x: 0, y: 0, text: "Host" } }],
    });
    const boxId = seeded.createdIds[0];
    store.patch(boardId, { baseRev: seeded.rev, author: "vera", ops: [{ op: "change", id: boxId, set: { text: "A" } }] });
    const box = findElement(store.read(boardId).elements, boxId);
    const first = store.save(boardId, {
      baseRev: seeded.rev,
      author: "person",
      changed: [{ ...box, x: 5 }],
      key: "save-1",
    });
    expect(first.conflicts).toHaveLength(0);
    const again = store.save(boardId, {
      baseRev: seeded.rev,
      author: "person",
      changed: [{ ...box, x: 5 }],
      key: "save-1",
    });
    expect(again.rev).toBe(first.rev);
    expect(store.read(boardId).rev).toBe(first.rev);
    store.close();
  });

  test("only the newest 500 keys per board are remembered", () => {
    const store = openBoardStore(scratchPath("key-limit"));
    const boardId = store.create("Keys", "person");
    const seeded = store.patch(boardId, {
      baseRev: 1,
      author: "person",
      ops: [{ op: "add", element: { type: "box", x: 0, y: 0 } }],
    });
    const boxId = seeded.createdIds[0];
    let rev = seeded.rev;
    const revByKey = new Map<string, number>();
    for (let step = 0; step < 505; step += 1) {
      const box = findElement(store.read(boardId).elements, boxId);
      const result = store.save(boardId, { baseRev: rev, author: "person", changed: [{ ...box, x: step + 1 }], key: `k${step}` });
      revByKey.set(`k${step}`, result.rev);
      rev = result.rev;
    }
    const repeatNewest = store.save(boardId, { baseRev: rev, author: "person", changed: [{ ...findElement(store.read(boardId).elements, boxId), x: 999 }], key: "k504" });
    expect(repeatNewest.rev).toBe(rev);
    expect(revByKey.get("k504")).toBeDefined();
    const repeatOldest = store.save(boardId, { baseRev: rev, author: "person", changed: [{ ...findElement(store.read(boardId).elements, boxId), x: 998 }], key: "k0" });
    expect(repeatOldest.rev).toBeGreaterThan(rev);
    store.close();
  });
});

describe("conflict author", () => {
  test("a conflict records the author of mine", () => {
    const store = openBoardStore(scratchPath("author"));
    const boardId = store.create("Authors", "person");
    const seeded = store.patch(boardId, {
      baseRev: 1,
      author: "person",
      ops: [{ op: "add", element: { type: "box", x: 0, y: 0, text: "Host" } }],
    });
    const boxId = seeded.createdIds[0];
    store.patch(boardId, { baseRev: seeded.rev, author: "vera", ops: [{ op: "change", id: boxId, set: { text: "A" } }] });
    store.patch(boardId, { baseRev: seeded.rev, author: "agent", ops: [{ op: "change", id: boxId, set: { text: "B" } }] });
    expect(store.openConflicts(boardId)[0].author).toBe("agent");
    store.close();
  });
});

describe("store refusals", () => {
  test("a bad op is refused before anything is written", () => {
    const store = openBoardStore(scratchPath("bad-op"));
    const boardId = store.create("Bad", "person");
    let code = "";
    try {
      store.patch(boardId, { baseRev: 1, author: "person", ops: [{ op: "add", element: { type: "box" } }, { op: "move", id: "e1" } as never] });
    } catch (error) {
      code = error instanceof BoardRefusal ? error.code : "other";
    }
    expect(code).toBe("bad_op");
    expect(store.read(boardId).rev).toBe(1);
    store.close();
  });
});

describe("patch with a key", () => {
  test("a patch repeated with the same key changes nothing and returns the same created ids", () => {
    const store = openBoardStore(scratchPath("patch-key"));
    const boardId = store.create("Patch keys", "person");
    const input = {
      baseRev: 1,
      author: "agent",
      key: "agent-add-1",
      ops: [{ op: "add" as const, element: { type: "box" as const, x: 0, y: 0, text: "Once" } }],
    };
    const first = store.patch(boardId, input);
    const revAfterFirst = store.read(boardId).rev;
    const second = store.patch(boardId, { ...input, baseRev: first.rev });
    const board = store.read(boardId);
    expect(first.createdIds).toHaveLength(1);
    expect(second.createdIds).toEqual(first.createdIds);
    expect(second.rev).toBe(revAfterFirst);
    expect(board.rev).toBe(revAfterFirst);
    expect(board.elements.filter((element) => !element.isDeleted && element.id === first.createdIds[0])).toHaveLength(1);
    store.close();
  });

  test("a patch refused under a key is not remembered, so a corrected resend applies", () => {
    const store = openBoardStore(scratchPath("patch-key-refused"));
    const boardId = store.create("Refused", "person");
    const refused = { baseRev: 1, author: "agent", key: "retry-1", ops: [{ op: "remove" as const, id: "missing" }] };
    expect(() => store.patch(boardId, refused)).toThrow(BoardRefusal);
    const applied = store.patch(boardId, {
      baseRev: 1,
      author: "agent",
      key: "retry-1",
      ops: [{ op: "add", element: { type: "box", x: 0, y: 0, text: "Later" } }],
    });
    expect(applied.createdIds).toHaveLength(1);
    const live = store.read(boardId).elements.filter((element) => !element.isDeleted);
    expect(live.filter((element) => element.id === applied.createdIds[0])).toHaveLength(1);
    store.close();
  });
});
