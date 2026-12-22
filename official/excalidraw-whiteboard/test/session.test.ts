import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import type { BoardElement, Op } from "../core/types";
import { BoardRefusal } from "../core/types";
import { BoardSession } from "../core/session";
import { sameContent } from "../core/merge";
import { setTextContent, markDeleted } from "../core/create";
import { openBoardStore } from "../store";
import type { BoardStore } from "../store";
import { BoardSync } from "../browser/sync";
import type { SyncHost } from "../browser/sync";
import type { BoardApi, ChangesAnswer, ConflictView } from "../browser/api";

const OUT_DIR = join(import.meta.dir, "../out/session-test");

type Faults = {
  failBeforeStore(): boolean;
  loseAnswerAfterStore(): boolean;
};

const NO_FAULTS: Faults = { failBeforeStore: () => false, loseAnswerAfterStore: () => false };

type FakeApi = BoardApi & { saves: number; latestRev(): number };

function storeApi(store: BoardStore, boardId: string, faults: Faults): FakeApi {
  const answer = (since: number, sentIds: readonly string[] = []): ChangesAnswer => {
    const changes = store.changesSince(boardId, since, sentIds);
    return { rev: changes.rev, elements: changes.elements, conflicts: store.openConflicts(boardId) as ConflictView[] };
  };
  const api: FakeApi = {
    saves: 0,
    latestRev: () => store.read(boardId).rev,
    async board() {
      const board = store.read(boardId);
      return { ...board, conflicts: store.openConflicts(boardId) as ConflictView[], you: "page" };
    },
    async save(key, baseRev, changed, base) {
      api.saves += 1;
      if (faults.failBeforeStore()) {
        throw new Error("save never arrived");
      }
      const input = { baseRev, author: "page", changed, base, key };
      store.save(boardId, input);
      if (faults.loseAnswerAfterStore()) {
        throw new Error("answer lost");
      }
      return answer(baseRev, changed.map((element) => element.id));
    },
    async changes(since) {
      return answer(since);
    },
    async resolve(conflictId, choice) {
      return store.resolveConflict(conflictId, choice, "page");
    },
    eventsUrl: () => "",
  };
  return api;
}

type Page = {
  scene: BoardElement[];
  busy: Set<string>;
  conflicts: ConflictView[];
  saved: boolean;
  session: BoardSession;
  sync: BoardSync;
  api: FakeApi;
};

function openPage(store: BoardStore, boardId: string, faults: Faults = NO_FAULTS): Page {
  const board = store.read(boardId);
  const page = {
    scene: [...board.elements],
    busy: new Set<string>(),
    conflicts: [],
    saved: true,
    session: new BoardSession({ rev: board.rev, elements: board.elements }),
    api: storeApi(store, boardId, faults),
  } as Omit<Page, "sync"> & { sync?: BoardSync };
  page.sync = new BoardSync(page.session, page.api, hostFor(page as Page), store.openConflicts(boardId) as ConflictView[]);
  return page as Page;
}

function hostFor(page: Page): SyncHost {
  return {
    readScene: () => page.scene.slice(),
    busyIds: () => new Set(page.busy),
    pointerDown: () => false,
    applyScene: (elements) => {
      page.scene = elements.slice();
    },
    showConflicts: (conflicts) => {
      page.conflicts = conflicts;
    },
    showSaveState: (saved) => {
      page.saved = saved;
    },
    showGone: () => undefined,
  };
}

async function syncNow(page: Page): Promise<void> {
  page.sync.announce(page.api.latestRev());
  page.sync.request();
  await page.sync.done();
}

function find(page: Page, id: string): BoardElement {
  const found = page.scene.find((item) => item.id === id);
  if (!found) {
    throw new Error(`no element ${id}`);
  }
  return found;
}

function textOf(element: BoardElement): unknown {
  return (element as { text?: unknown }).text;
}

// Changes the element in place, as Excalidraw does.
function replaceInScene(page: Page, next: BoardElement): void {
  Object.assign(find(page, next.id), next);
}

function seedBoard(store: BoardStore): string {
  const boardId = store.create("Board", "person");
  const ops: Op[] = [
    { op: "add", element: { id: "e1", type: "box", x: 0, y: 0, width: 200, height: 100, text: "Old" } },
    { op: "add", element: { id: "e2", type: "box", x: 400, y: 0, width: 200, height: 100, text: "Other" } },
  ];
  store.patch(boardId, { baseRev: store.read(boardId).rev, author: "agent", ops });
  return boardId;
}

function agentChange(store: BoardStore, boardId: string, ops: Op[]): void {
  store.patch(boardId, { baseRev: store.read(boardId).rev, author: "agent", ops });
}

let store: BoardStore;
let databasePath: string;

beforeEach(() => {
  mkdirSync(OUT_DIR, { recursive: true });
  databasePath = join(OUT_DIR, `session-${crypto.randomUUID()}.sqlite`);
  store = openBoardStore(databasePath);
});

afterEach(() => {
  store.close();
  for (const suffix of ["", "-wal", "-shm"]) {
    rmSync(databasePath + suffix, { force: true });
  }
});

describe("typing and holds", () => {
  test("text being typed is held while others change it, and a conflict keeps both texts", async () => {
    const boardId = seedBoard(store);
    const person = openPage(store, boardId);
    replaceInScene(person, setTextContent(find(person, "e1:label"), "Worker"));
    person.busy.add("e1:label");

    agentChange(store, boardId, [{ op: "change", id: "e1", set: { text: "Helper" } }]);
    await syncNow(person);

    expect(textOf(find(person, "e1:label"))).toBe("Worker");
    expect(person.session.held.has("e1:label")).toBe(true);

    person.busy.clear();
    await syncNow(person);

    const conflicts = store.openConflicts(boardId);
    expect(conflicts).toHaveLength(1);
    expect(conflicts[0].mine).toBe("Worker");
    expect(conflicts[0].kept).toBe("Helper");
    expect(textOf(find(person, "e1:label"))).toBe("Helper");
    expect(person.conflicts.map((conflict) => conflict.id)).toEqual(conflicts.map((conflict) => conflict.id));
  });

  test("with typing stopped and no change, the held element catches up to the stored version", async () => {
    const boardId = seedBoard(store);
    const person = openPage(store, boardId);
    person.busy.add("e1:label");

    agentChange(store, boardId, [{ op: "change", id: "e1", set: { text: "Helper" } }]);
    await syncNow(person);
    expect(person.session.held.has("e1:label")).toBe(true);

    person.busy.clear();
    await syncNow(person);

    expect(person.session.held.size).toBe(0);
    expect(textOf(find(person, "e1:label"))).toBe("Helper");
    expect(store.openConflicts(boardId)).toHaveLength(0);
  });
});

describe("failed saves", () => {
  test("a save that never arrived is sent again once, with no duplicate", async () => {
    const boardId = seedBoard(store);
    let failNext = true;
    const faults: Faults = { failBeforeStore: () => failNext, loseAnswerAfterStore: () => false };
    const person = openPage(store, boardId, faults);
    replaceInScene(person, { ...find(person, "e2"), x: 900 });
    const before = store.read(boardId).rev;

    await syncNow(person);
    expect(person.saved).toBe(false);
    expect(store.read(boardId).rev).toBe(before);

    failNext = false;
    await syncNow(person);
    expect(person.saved).toBe(true);
    expect(store.read(boardId).rev).toBe(before + 1);
    expect(store.read(boardId).elements.find((item) => item.id === "e2")?.x).toBe(900);
  });

  test("a save stored whose answer was lost is not applied twice", async () => {
    const boardId = seedBoard(store);
    let loseNext = true;
    const faults: Faults = { failBeforeStore: () => false, loseAnswerAfterStore: () => loseNext };
    const person = openPage(store, boardId, faults);
    replaceInScene(person, { ...find(person, "e2"), x: 900 });
    const before = store.read(boardId).rev;

    await syncNow(person);
    expect(person.saved).toBe(false);
    expect(store.read(boardId).rev).toBe(before + 1);

    loseNext = false;
    await syncNow(person);
    expect(person.saved).toBe(true);
    expect(store.read(boardId).rev).toBe(before + 1);
    expect(store.read(boardId).elements.find((item) => item.id === "e2")?.x).toBe(900);
  });
});

describe("a page that missed more than the kept revisions", () => {
  const AGED_EDITS = 600;

  test("a page with no edits pulls the whole board and ends equal to the store", async () => {
    const boardId = seedBoard(store);
    const person = openPage(store, boardId);
    for (let step = 1; step <= AGED_EDITS; step += 1) {
      agentChange(store, boardId, [{ op: "change", id: "e2", set: { x: 400 + step } }]);
    }

    await syncNow(person);

    const stored = store.read(boardId).elements;
    expect(person.saved).toBe(true);
    expect(person.scene).toHaveLength(stored.length);
    for (const element of stored) {
      const shown = person.scene.find((item) => item.id === element.id);
      expect(shown && sameContent(shown, element)).toBe(true);
    }
  });

  test("an unanswered batch whose base has aged out goes through on retry", async () => {
    const boardId = seedBoard(store);
    let failNext = true;
    const faults: Faults = { failBeforeStore: () => failNext, loseAnswerAfterStore: () => false };
    const person = openPage(store, boardId, faults);
    replaceInScene(person, { ...find(person, "e2"), x: 900 });

    await syncNow(person);
    expect(person.saved).toBe(false);

    for (let step = 1; step <= AGED_EDITS; step += 1) {
      agentChange(store, boardId, [{ op: "change", id: "e1", set: { x: step } }]);
    }

    failNext = false;
    await syncNow(person);
    expect(person.saved).toBe(true);
    expect(store.read(boardId).elements.find((item) => item.id === "e2")?.x).toBe(900);
  });
});

describe("seeded simulation", () => {
  const ROUNDS = 200;
  const PAGE_COUNT = 3;

  const SEEDS = Array.from({ length: 300 }, (_, index) => index + 1);

  test.each(SEEDS)("three pages and an agent converge (seed %i)", async (seed) => {
    const random = mulberry32(seed);
    const boardId = seedBoard(store);
    let injectFaults = true;
    const faults: Faults = {
      failBeforeStore: () => injectFaults && random() < 0.15,
      loseAnswerAfterStore: () => injectFaults && random() < 0.1,
    };
    const pages = Array.from({ length: PAGE_COUNT }, () => openPage(store, boardId, faults));

    for (let round = 0; round < ROUNDS; round += 1) {
      const page = pages[Math.floor(random() * pages.length)];
      const roll = random();
      if (roll < 0.35) {
        editRandomly(page, random);
      } else if (roll < 0.5) {
        page.busy = new Set(random() < 0.5 ? ["e1:label"] : []);
      } else if (roll < 0.8) {
        await syncNow(page);
      } else {
        agentEditRandomly(store, boardId, random);
      }
    }

    injectFaults = false;
    for (const page of pages) {
      page.busy.clear();
    }
    for (let pass = 0; pass < 3; pass += 1) {
      for (const page of pages) {
        await syncNow(page);
      }
    }

    const stored = new Map(store.read(boardId).elements.map((item) => [item.id, item]));
    for (const page of pages) {
      expect(page.session.outgoing(page.scene, new Set())).toHaveLength(0);
      expect(sameBoard(page.scene, stored)).toBe(true);
      const savesBefore = page.api.saves;
      await syncNow(page);
      expect(page.api.saves).toBe(savesBefore);
    }
  });
});

function editRandomly(page: Page, random: () => number): void {
  const boxes = page.scene.filter((item) => item.type === "rectangle");
  if (boxes.length === 0) {
    return;
  }
  const box = boxes[Math.floor(random() * boxes.length)];
  const choice = random();
  if (box.isDeleted) {
    if (choice < 0.5) {
      restoreBox(page, box);
    }
  } else if (choice < 0.5) {
    replaceInScene(page, { ...box, x: box.x + Math.round(random() * 40) } as BoardElement);
  } else if (choice < 0.8) {
    const label = page.scene.find((item) => item.id === `${box.id}:label`);
    if (label && !label.isDeleted) {
      replaceInScene(page, setTextContent(label, `text ${Math.round(random() * 1000)}`));
    }
  } else {
    replaceInScene(page, markDeleted(box));
  }
}

function restoreBox(page: Page, box: BoardElement): void {
  replaceInScene(page, { ...box, isDeleted: false } as BoardElement);
  const label = page.scene.find((item) => item.id === `${box.id}:label`);
  if (label && label.isDeleted) {
    replaceInScene(page, { ...label, isDeleted: false } as BoardElement);
  }
}

function agentEditRandomly(store: BoardStore, boardId: string, random: () => number): void {
  const ids = ["e1", "e2"];
  const id = ids[Math.floor(random() * ids.length)];
  const roll = random();
  const op: Op =
    roll < 0.2
      ? { op: "remove", id }
      : roll < 0.5
        ? { op: "change", id, set: { x: Math.round(random() * 600), y: Math.round(random() * 200) } }
        : { op: "change", id, set: { text: `agent ${Math.round(random() * 1000)}` } };
  try {
    agentChange(store, boardId, [op]);
  } catch (error) {
    if (!(error instanceof BoardRefusal)) {
      throw error;
    }
  }
}

function sameBoard(scene: readonly BoardElement[], stored: Map<string, BoardElement>): boolean {
  if (scene.length !== stored.size) {
    return false;
  }
  return scene.every((element) => {
    const other = stored.get(element.id);
    return other !== undefined && sameContent(element, other);
  });
}

function mulberry32(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let value = state;
    value = Math.imul(value ^ (value >>> 15), value | 1);
    value ^= value + Math.imul(value ^ (value >>> 7), value | 61);
    return ((value ^ (value >>> 14)) >>> 0) / 4294967296;
  };
}
