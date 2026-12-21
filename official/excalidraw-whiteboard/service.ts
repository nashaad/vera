import { Database } from "bun:sqlite";
import type { BoardElement } from "./core/types";
import type { Board, BoardStore, OpenConflict, PatchInput, SaveInput, WriteResult } from "./store";

export type BoardSummary = { id: string; title: string; rev: number };
export type ChangesAnswer = { rev: number; elements: BoardElement[] };

export type BoardService = {
  list(): Promise<BoardSummary[]>;
  create(title: string, author: string): Promise<string>;
  read(id: string): Promise<Board>;
  patch(id: string, input: PatchInput): Promise<WriteResult>;
  save(id: string, input: SaveInput & { key: string }): Promise<WriteResult>;
  changesSince(id: string, rev: number, alsoIds?: readonly string[]): Promise<ChangesAnswer>;
  openConflicts(id: string): Promise<OpenConflict[]>;
  resolveConflict(conflictId: number, choice: "mine" | "kept", author: string): Promise<{ rev: number }>;
  watch(boardId: string, onRevision: (rev: number) => void): () => void;
  close(): void;
};

const WATCH_INTERVAL_MS = 100;
const RETRY_ATTEMPTS = 50;
const RETRY_DELAY_MS = 100;

type Watcher = { listeners: Set<(rev: number) => void>; lastRev: number; timer: Timer };

export function localBoardService(store: BoardStore, dataPath: string): BoardService {
  const reader = new Database(dataPath, { readonly: true });
  reader.exec("PRAGMA busy_timeout = 5000");
  const watchers = new Map<string, Watcher>();

  function checkRevision(boardId: string, watcher: Watcher): void {
    const row = reader.query<{ rev: number }, [string]>("SELECT rev FROM boards WHERE id = ?").get(boardId);
    if (!row || row.rev === watcher.lastRev) {
      return;
    }
    watcher.lastRev = row.rev;
    for (const listener of watcher.listeners) {
      listener(row.rev);
    }
  }

  function startWatching(boardId: string, onRevision: (rev: number) => void): () => void {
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
    current.listeners.add(onRevision);
    checkRevision(boardId, current);
    return () => {
      current.listeners.delete(onRevision);
      if (current.listeners.size === 0) {
        clearInterval(current.timer);
        watchers.delete(boardId);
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
    async list() {
      return retryWhileLocked(() =>
        reader
          .query<BoardSummary, []>("SELECT id, title, rev FROM boards ORDER BY rowid")
          .all(),
      );
    },
    async create(title, author) {
      return retryWhileLocked(() => store.create(title, author));
    },
    async read(id) {
      return retryWhileLocked(() => store.read(id));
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
