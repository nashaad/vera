import { Database } from "bun:sqlite";
import type { BoardElement } from "./core/types";
import { listSummaries } from "./store";
import type { Board, BoardList, BoardStore, BoardSummary, OpenConflict, PatchInput, SaveInput, WriteResult } from "./store";
import { toLibraryAnswer } from "./library";
import type { LibraryAnswer } from "./library";

export type { BoardList, BoardSummary, LibraryAnswer };
export type WatchListener = { onRevision(rev: number): void; onGone(): void };
export type ChangesAnswer = { rev: number; elements: BoardElement[] };

export type BoardService = {
  list(limit: number): Promise<BoardList>;
  listStarred(limit: number): Promise<BoardList>;
  libraryItems(limit: number, starredOnly: boolean): Promise<LibraryAnswer>;
  setStarred(id: string, starred: boolean): Promise<void>;
  deleteBoard(id: string): Promise<void>;
  create(title: string, author: string): Promise<string>;
  read(id: string): Promise<Board>;
  // current is true when rev names the board's current revision, so the picture may be cached for good.
  preview(id: string, rev: number | null): Promise<{ svg: string; current: boolean }>;
  patch(id: string, input: PatchInput): Promise<WriteResult>;
  save(id: string, input: SaveInput & { key: string }): Promise<WriteResult>;
  changesSince(id: string, rev: number, alsoIds?: readonly string[]): Promise<ChangesAnswer>;
  openConflicts(id: string): Promise<OpenConflict[]>;
  resolveConflict(conflictId: number, choice: "mine" | "kept", author: string): Promise<{ rev: number }>;
  watch(boardId: string, listener: WatchListener): () => void;
  close(): void;
};

const WATCH_INTERVAL_MS = 100;
const RETRY_ATTEMPTS = 50;
const RETRY_DELAY_MS = 100;

type Watcher = { listeners: Set<WatchListener>; lastRev: number; timer: Timer };

export function localBoardService(store: BoardStore, dataPath: string): BoardService {
  const reader = new Database(dataPath, { readonly: true });
  reader.exec("PRAGMA busy_timeout = 5000");
  const watchers = new Map<string, Watcher>();

  function checkRevision(boardId: string, watcher: Watcher): void {
    const row = reader.query<{ rev: number }, [string]>("SELECT rev FROM boards WHERE id = ?").get(boardId);
    if (!row) {
      reportGone(boardId, watcher);
      return;
    }
    if (row.rev === watcher.lastRev) {
      return;
    }
    watcher.lastRev = row.rev;
    for (const listener of watcher.listeners) {
      listener.onRevision(row.rev);
    }
  }

  // The watcher stops first, so a listener that is told about the deletion cannot be told twice.
  function reportGone(boardId: string, watcher: Watcher): void {
    stopWatcher(boardId, watcher);
    for (const listener of watcher.listeners) {
      listener.onGone();
    }
    watcher.listeners.clear();
  }

  function stopWatcher(boardId: string, watcher: Watcher): void {
    clearInterval(watcher.timer);
    if (watchers.get(boardId) === watcher) {
      watchers.delete(boardId);
    }
  }

  function startWatching(boardId: string, listener: WatchListener): () => void {
    let watcher = watchers.get(boardId);
    if (!watcher) {
      const created: Watcher = {
        listeners: new Set(),
        lastRev: -1,
        timer: setInterval(() => checkRevision(boardId, created), WATCH_INTERVAL_MS),
      };
      watcher = created;
      watchers.set(boardId, created);
    }
    const current = watcher;
    current.listeners.add(listener);
    checkRevision(boardId, current);
    return () => {
      current.listeners.delete(listener);
      if (current.listeners.size === 0) {
        stopWatcher(boardId, current);
      }
    };
  }

  return {
    close() {
      for (const watcher of watchers.values()) {
        clearInterval(watcher.timer);
      }
      watchers.clear();
      reader.close();
    },
    async list(limit) {
      return retryWhileLocked(() => listSummaries(reader, false, limit));
    },
    async listStarred(limit) {
      return retryWhileLocked(() => listSummaries(reader, true, limit));
    },
    async libraryItems(limit, starredOnly) {
      return retryWhileLocked(() => toLibraryAnswer(listSummaries(reader, starredOnly, limit, true)));
    },
    async setStarred(id, starred) {
      return retryWhileLocked(() => store.setStarred(id, starred));
    },
    async deleteBoard(id) {
      return retryWhileLocked(() => store.deleteBoard(id));
    },
    async create(title, author) {
      return retryWhileLocked(() => store.create(title, author));
    },
    async read(id) {
      return retryWhileLocked(() => store.read(id));
    },
    async preview(id, rev) {
      return retryWhileLocked(() => {
        const answer = store.preview(id);
        return { svg: answer.svg, current: rev === answer.rev };
      });
    },
    async patch(id, input) {
      return retryWhileLocked(() => store.patch(id, input));
    },
    async save(id, input) {
      return retryWhileLocked(() => store.save(id, input));
    },
    async changesSince(id, rev, alsoIds) {
      return retryWhileLocked(() => store.changesSince(id, rev, alsoIds));
    },
    async openConflicts(id) {
      return retryWhileLocked(() => store.openConflicts(id));
    },
    async resolveConflict(conflictId, choice, author) {
      return retryWhileLocked(() => store.resolveConflict(conflictId, choice, author));
    },
    watch: startWatching,
  };
}

async function retryWhileLocked<T>(work: () => T): Promise<T> {
  for (let attempt = 1; ; attempt += 1) {
    try {
      return work();
    } catch (error) {
      if (!isLockError(error) || attempt >= RETRY_ATTEMPTS) {
        throw error;
      }
      await Bun.sleep(RETRY_DELAY_MS);
    }
  }
}

function isLockError(error: unknown): boolean {
  return error instanceof Error && /database is locked|SQLITE_BUSY/.test(error.message);
}

export function prepareDataFile(path: string): void {
  const db = new Database(path, { create: true });
  db.exec("PRAGMA journal_mode = WAL");
  db.close();
}
