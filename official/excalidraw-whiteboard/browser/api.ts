import type { BoardElement } from "../core/types";

export type ConflictView = {
  id: number;
  elementId: string;
  field: "text" | "deleted";
  author?: string;
  base: unknown;
  mine: unknown;
  kept: unknown;
};

export type BoardAnswer = {
  id: string;
  title: string;
  rev: number;
  elements: BoardElement[];
  conflicts: ConflictView[];
  you: string;
};

export type ChangesAnswer = {
  rev: number;
  elements: BoardElement[];
  conflicts: ConflictView[];
};

export type BoardApi = {
  board(): Promise<BoardAnswer>;
  save(key: string, baseRev: number, changed: BoardElement[], base: BoardElement[]): Promise<ChangesAnswer>;
  changes(since: number): Promise<ChangesAnswer>;
  resolve(conflictId: number, choice: "mine" | "kept"): Promise<{ rev: number }>;
  eventsUrl(): string;
};

// Thrown when the store no longer has the drawing, for example after it was deleted.
export class BoardGoneError extends Error {}

export function createBoardApi(prefix: string, boardId: string, author: string): BoardApi {
  const boardQuery = `id=${encodeURIComponent(boardId)}`;

  async function request<T>(path: string, init: RequestInit = {}): Promise<T> {
    const headers = { "x-board-author": author, ...(init.headers ?? {}) };
    const response = await fetch(`${prefix}/${path}`, { ...init, headers });
    if (!response.ok) {
      const body = (await response.json().catch(() => ({}))) as { error?: string; code?: string };
      if (body.code === "unknown_board") {
        throw new BoardGoneError(body.error ?? "no such drawing");
      }
      throw new Error(`${response.status} ${body.error ?? "request failed"}`);
    }
    return (await response.json()) as T;
  }

  function postJson<T>(path: string, body: unknown): Promise<T> {
    return request<T>(path, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    });
  }

  return {
    board: () => request<BoardAnswer>(`board?${boardQuery}`),
    save: (key, baseRev, changed, base) => postJson<ChangesAnswer>("save", { id: boardId, key, baseRev, changed, base }),
    changes: (since) => request<ChangesAnswer>(`changes?${boardQuery}&since=${since}`),
    resolve: (conflictId, choice) => postJson<{ rev: number }>("resolve", { conflictId, choice }),
    eventsUrl: () => `${prefix}/events?${boardQuery}&as=${encodeURIComponent(author)}`,
  };
}
