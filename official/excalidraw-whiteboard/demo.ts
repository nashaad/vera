import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { openBoardStore, type Board } from "./store";
import type { BoardElement, Op } from "./core/types";

const OUT_DIR = join(import.meta.dir, "out");
const STORY_DB = join(OUT_DIR, "demo.sqlite");
const LARGE_DB = join(OUT_DIR, "demo-large.sqlite");
const EXPORT_PATH = join(OUT_DIR, "demo.excalidraw");
const LARGE_BOX_COUNT = 1500;
const OPS_PER_PATCH = 200;

function resetFile(path: string): void {
  for (const suffix of ["", "-wal", "-shm"]) {
    rmSync(path + suffix, { force: true });
  }
}

function removeSidecars(path: string): void {
  for (const suffix of ["-wal", "-shm"]) {
    rmSync(path + suffix, { force: true });
  }
}

function exportBoard(board: Board): void {
  const elements = board.elements.filter((element) => !element.isDeleted);
  const scene = { type: "excalidraw", version: 2, source: "vera-board", elements, appState: {}, files: {} };
  writeFileSync(EXPORT_PATH, JSON.stringify(scene, null, 2));
  console.log(`wrote ${EXPORT_PATH} with ${elements.length} elements`);
}

function runStory(): void {
  resetFile(STORY_DB);
  const store = openBoardStore(STORY_DB);
  const boardId = store.create("Planning board", "agent");

  const seeded = store.patch(boardId, {
    baseRev: 1,
    author: "agent",
    ops: [
      { op: "add", element: { type: "box", x: 0, y: 0, text: "Host" } },
      { op: "add", element: { type: "box", x: 400, y: 0, text: "Agent" } },
      { op: "add", element: { type: "arrow", from: "e1", to: "e2" } },
    ],
  });
  const [hostId, agentId] = seeded.createdIds;
  const sharedBase = seeded.rev;

  store.patch(boardId, {
    baseRev: sharedBase,
    author: "person",
    ops: [{ op: "change", id: hostId, set: { y: 200 } }],
  });
  const renamed = store.patch(boardId, {
    baseRev: sharedBase,
    author: "agent",
    ops: [{ op: "change", id: hostId, set: { text: "Vera host" } }],
  });
  console.log(`move and rename merged at rev ${renamed.rev}, conflicts ${renamed.conflicts.length}`);

  const first = store.patch(boardId, {
    baseRev: renamed.rev,
    author: "person",
    ops: [{ op: "change", id: agentId, set: { text: "Agent A" } }],
  });
  const second = store.patch(boardId, {
    baseRev: renamed.rev,
    author: "vera",
    ops: [{ op: "change", id: agentId, set: { text: "Agent B" } }],
  });
  console.log(`rename race: first writer at rev ${first.rev}, second writer ${second.conflicts.length} conflict, head rev ${second.rev}`);

  const [conflict] = store.openConflicts(boardId);
  store.resolveConflict(conflict.id, "mine", "person");
  console.log(`conflict ${conflict.id} resolved, open conflicts now ${store.openConflicts(boardId).length}`);

  exportBoard(store.read(boardId));
  store.close();
  removeSidecars(STORY_DB);
}

function addBoxOps(start: number, count: number): Op[] {
  return Array.from({ length: count }, (_, offset) => ({
    op: "add" as const,
    element: { type: "box" as const, x: (start + offset) * 240, y: 0, text: `item ${start + offset}` },
  }));
}

function runTimings(): void {
  resetFile(LARGE_DB);
  const store = openBoardStore(LARGE_DB);
  const boardId = store.create("Large board", "agent");

  let rev = 1;
  for (let added = 0; added < LARGE_BOX_COUNT; added += OPS_PER_PATCH) {
    const count = Math.min(OPS_PER_PATCH, LARGE_BOX_COUNT - added);
    rev = store.patch(boardId, { baseRev: rev, author: "agent", ops: addBoxOps(added, count) }).rev;
  }
  const filled = store.read(boardId);
  console.log(`large board: ${filled.elements.filter((element) => !element.isDeleted).length} live elements at rev ${rev}`);

  const patchStart = performance.now();
  const patched = store.patch(boardId, {
    baseRev: rev,
    author: "person",
    ops: [{ op: "change", id: "e1", set: { x: 42 } }],
  });
  const patchMs = performance.now() - patchStart;

  const target = findBoxElement(store.read(boardId), "e1");
  const saveStart = performance.now();
  store.save(boardId, { baseRev: patched.rev, author: "person", changed: [{ ...target, x: target.x + 10 }] });
  const saveMs = performance.now() - saveStart;

  console.log(`one patch (1 op) on 3000 elements: ${patchMs.toFixed(2)} ms`);
  console.log(`one save (1 element) on 3000 elements: ${saveMs.toFixed(2)} ms`);
  store.close();
  removeSidecars(LARGE_DB);
}

function findBoxElement(board: Board, id: string): BoardElement {
  const found = board.elements.find((element) => element.id === id);
  if (!found) {
    throw new Error(`no element ${id}`);
  }
  return found;
}

mkdirSync(OUT_DIR, { recursive: true });
runStory();
runTimings();
