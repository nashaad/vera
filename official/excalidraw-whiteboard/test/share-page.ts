import type { BoardElement } from "../core/types";
import { BoardSession } from "../core/session";
import { BoardSync } from "../browser/sync";
import type { SyncHost } from "../browser/sync";
import type { BoardApi, ConflictView } from "../browser/api";
import type { RemoteBoardService } from "../share/remote-service";

export type Page = {
  boardId: string;
  scene: BoardElement[];
  busy: Set<string>;
  conflicts: ConflictView[];
  session: BoardSession;
  sync: BoardSync;
};

export async function untilAnswered<T>(work: () => Promise<T>, attempts = 300): Promise<T> {
  let lastError: unknown;
  for (let attempt = 0; attempt < attempts; attempt += 1) {
    try {
      return await work();
    } catch (error) {
      lastError = error;
      await Bun.sleep(20);
    }
  }
  throw lastError;
}

export async function openPage(service: RemoteBoardService, boardId: string): Promise<Page> {
  const board = await untilAnswered(() => service.read(boardId));
  const conflicts = await untilAnswered(() => service.openConflicts(boardId));
  const page = {
    boardId,
    scene: [...board.elements],
    busy: new Set<string>(),
    conflicts: [] as ConflictView[],
    session: new BoardSession({ rev: board.rev, elements: board.elements }),
  } as Omit<Page, "sync"> & { sync?: BoardSync };
  page.sync = new BoardSync(page.session, remoteApi(service, boardId), hostFor(page as Page), conflicts);
  return page as Page;
}

// The page's view of the wire: a save answer carries the stored form of what it sent and every open conflict.
export function remoteApi(service: RemoteBoardService, boardId: string): BoardApi {
  return {
    async board() {
      const board = await service.read(boardId);
      return { ...board, conflicts: await service.openConflicts(boardId), you: "" };
    },
    async save(key, baseRev, changed, base) {
      const answer = await service.save(boardId, { baseRev, author: "", changed, base, key });
      return { rev: answer.rev, elements: answer.elements, conflicts: answer.conflicts };
    },
    async changes(since) {
      const changes = await service.changesSince(boardId, since);
      return { rev: changes.rev, elements: changes.elements, conflicts: await service.openConflicts(boardId) };
    },
    async resolve(conflictId, choice) {
      return service.resolveConflict(conflictId, choice, "");
    },
    eventsUrl: () => "",
  };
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
    showSaveState: () => undefined,
    showGone: () => undefined,
  };
}
