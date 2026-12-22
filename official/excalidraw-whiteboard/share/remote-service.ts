import { BoardRefusal } from "../core/types";
import type { BoardElement } from "../core/types";
import type { BoardService, ChangesAnswer, WatchListener } from "../service";
import type { Board, BoardList, OpenConflict, PatchInput, SaveInput, WriteResult } from "../store";
import type { LibraryAnswer } from "../library";

export type Actor = "person" | "agent";
export type RemoteOptions = { url: string; key: string; as: Actor; fetch?: typeof fetch };
export type SaveAnswer = {
  rev: number;
  createdIds: string[];
  elements: BoardElement[];
  conflicts: OpenConflict[];
};
export type RemoteBoardService = Omit<BoardService, "save"> & {
  save(id: string, input: SaveInput & { key: string }): Promise<SaveAnswer>;
};

export class NetworkFailure extends Error {
  constructor(message: string) {
    super(message);
    this.name = "NetworkFailure";
  }
}

export class HttpStatusError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
    this.name = "HttpStatusError";
  }
}

const RESEND_ATTEMPTS = 5;
const RESEND_WAIT_MS = 20;
const RECONNECT_MS = 100;
const STALL_MS = 12000;

export function remoteBoardService(options: RemoteOptions): RemoteBoardService {
  const fetchImpl = options.fetch ?? fetch;
  const headers = { authorization: `Bearer ${options.key}` };

  async function exchange(method: string, path: string, body?: Record<string, unknown>): Promise<Response> {
    const init: RequestInit = { method, headers: { ...headers } };
    if (body !== undefined) {
      init.headers = { ...headers, "content-type": "application/json" };
      init.body = JSON.stringify(body);
    }
    return send(fetchImpl, `${options.url}${path}`, init);
  }

  async function call<T>(method: string, path: string, body?: Record<string, unknown>): Promise<T> {
    const response = await exchange(method, path, body);
    const payload = await readPayload(response);
    if (!response.ok) {
      throw refusalOrStatus(response.status, payload);
    }
    return payload as T;
  }

  async function callPicture(path: string): Promise<{ svg: string; current: boolean }> {
    const response = await exchange("GET", path);
    if (!response.ok) {
      throw refusalOrStatus(response.status, await readPayload(response));
    }
    const current = (response.headers.get("cache-control") ?? "").includes("immutable");
    return { svg: await response.text(), current };
  }

  function actorBody(extra: Record<string, unknown>): Record<string, unknown> {
    return { as: options.as, ...extra };
  }

  const stops = new Set<() => void>();

  return {
    close() {
      for (const stop of stops) {
        stop();
      }
      stops.clear();
    },
    async list(limit) {
      return call<BoardList>("GET", `/v1/boards?limit=${limit}`);
    },
    async listStarred(limit) {
      return call<BoardList>("GET", `/v1/boards?starred=1&limit=${limit}`);
    },
    async libraryItems(limit, starredOnly) {
      const starred = starredOnly ? "&starred=1" : "";
      return call<LibraryAnswer>("GET", `/v1/library-items?limit=${limit}${starred}`);
    },
    async setStarred(id, starred) {
      await call("POST", `/v1/boards/${encodeURIComponent(id)}/star`, actorBody({ starred }));
    },
    async deleteBoard(id) {
      await call("POST", `/v1/boards/${encodeURIComponent(id)}/delete`, actorBody({}));
    },
    async create(title) {
      const answer = await call<{ id: string }>("POST", "/v1/boards", actorBody({ title }));
      return answer.id;
    },
    async read(id) {
      return call<Board>("GET", `/v1/boards/${encodeURIComponent(id)}`);
    },
    async preview(id, rev) {
      const query = rev === null ? "" : `?rev=${rev}`;
      return callPicture(`/v1/boards/${encodeURIComponent(id)}/preview${query}`);
    },
    async patch(id, input: PatchInput) {
      const key = input.key ?? crypto.randomUUID();
      const body = actorBody({ baseRev: input.baseRev, ops: input.ops, key });
      return withResends(() =>
        call<WriteResult>("POST", `/v1/boards/${encodeURIComponent(id)}/patch`, body),
      );
    },
    async save(id, input) {
      const body = actorBody({ baseRev: input.baseRev, changed: input.changed, base: input.base, key: input.key });
      return call<SaveAnswer>("POST", `/v1/boards/${encodeURIComponent(id)}/save`, body);
    },
    async changesSince(id, rev, alsoIds = []) {
      const query = new URLSearchParams({ since: String(rev) });
      for (const elementId of alsoIds) {
        query.append("also", elementId);
      }
      return call<ChangesAnswer>("GET", `/v1/boards/${encodeURIComponent(id)}/changes?${query}`);
    },
    async openConflicts(id) {
      return call<OpenConflict[]>("GET", `/v1/boards/${encodeURIComponent(id)}/conflicts`);
    },
    async resolveConflict(conflictId, choice) {
      return call<{ rev: number }>("POST", `/v1/conflicts/${conflictId}/resolve`, actorBody({ choice }));
    },
    watch(boardId, listener) {
      const stop = watchEvents(fetchImpl, options, boardId, listener);
      stops.add(stop);
      return () => {
        stops.delete(stop);
        stop();
      };
    },
  };
}

async function send(fetchImpl: typeof fetch, url: string, init: RequestInit): Promise<Response> {
  try {
    return await fetchImpl(url, init);
  } catch (error) {
    throw new NetworkFailure(`request to ${url} failed: ${errorText(error)}`);
  }
}

async function readPayload(response: Response): Promise<Record<string, unknown>> {
  let text: string;
  try {
    text = await response.text();
  } catch (error) {
    throw new NetworkFailure(`reading the answer failed: ${errorText(error)}`);
  }
  return text === "" ? {} : (JSON.parse(text) as Record<string, unknown>);
}

function refusalOrStatus(status: number, payload: Record<string, unknown>): Error {
  const message = typeof payload.error === "string" ? payload.error : `status ${status}`;
  if (typeof payload.code === "string") {
    return new BoardRefusal(payload.code, message);
  }
  return new HttpStatusError(status, message);
}

// Only failures that may not have reached the server are sent again: network errors and 5xx answers.
// The same key goes with every resend, so a write that already landed changes nothing.
async function withResends<T>(work: () => Promise<T>): Promise<T> {
  let lastError: unknown;
  for (let attempt = 1; attempt <= RESEND_ATTEMPTS; attempt += 1) {
    try {
      return await work();
    } catch (error) {
      if (!isTransient(error)) {
        throw error;
      }
      lastError = error;
      await Bun.sleep(RESEND_WAIT_MS * attempt);
    }
  }
  throw lastError;
}

function isTransient(error: unknown): boolean {
  return error instanceof NetworkFailure || (error instanceof HttpStatusError && error.status >= 500);
}

function watchEvents(fetchImpl: typeof fetch, options: RemoteOptions, boardId: string, listener: WatchListener): () => void {
  let stopped = false;
  let current: AbortController | undefined;
  // A deleted board ends the stream for good, so the loop must not reconnect.
  const relay: WatchListener = {
    onRevision: (rev) => listener.onRevision(rev),
    onGone: () => {
      stopped = true;
      current?.abort();
      listener.onGone();
    },
  };
  const loop = async () => {
    while (!stopped) {
      current = new AbortController();
      try {
        await readEventStream(fetchImpl, options, boardId, current, relay);
      } catch {
        // A dropped or stalled stream is opened again below.
      }
      if (!stopped) {
        await Bun.sleep(RECONNECT_MS);
      }
    }
  };
  void loop();
  return () => {
    stopped = true;
    current?.abort();
  };
}

async function readEventStream(
  fetchImpl: typeof fetch,
  options: RemoteOptions,
  boardId: string,
  controller: AbortController,
  listener: WatchListener,
): Promise<void> {
  const url = `${options.url}/v1/boards/${encodeURIComponent(boardId)}/events`;
  const response = await send(fetchImpl, url, { headers: { authorization: `Bearer ${options.key}` }, signal: controller.signal });
  if (!response.ok || response.body === null) {
    throw new HttpStatusError(response.status, "event stream refused");
  }
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  let stall = setTimeout(() => controller.abort(), STALL_MS);
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) {
        return;
      }
      clearTimeout(stall);
      stall = setTimeout(() => controller.abort(), STALL_MS);
      buffer += decoder.decode(value, { stream: true });
      let end = buffer.indexOf("\n\n");
      while (end >= 0) {
        deliverEvent(buffer.slice(0, end), listener);
        buffer = buffer.slice(end + 2);
        end = buffer.indexOf("\n\n");
      }
    }
  } finally {
    clearTimeout(stall);
  }
}

function deliverEvent(block: string, listener: WatchListener): void {
  for (const line of block.split("\n")) {
    if (!line.startsWith("data:")) {
      continue;
    }
    const payload = JSON.parse(line.slice("data:".length)) as { rev?: unknown; gone?: unknown };
    if (payload.gone === true) {
      listener.onGone();
    } else if (typeof payload.rev === "number") {
      listener.onRevision(payload.rev);
    }
  }
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
