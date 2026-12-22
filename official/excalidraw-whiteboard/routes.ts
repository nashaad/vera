import { BUNDLE_PATH } from "./build";
import { BoardRefusal } from "./core/types";
import type { BoardElement } from "./core/types";
import type { BoardService, WatchListener } from "./service";
import { previewHeaders } from "./preview";
import { HttpError, readListLimit, readPreviewRev, requireFlag, wantsStarredOnly } from "./board-params";
import { readLibraryLimit } from "./library";

export type AuthorFor = (request: Request) => string | undefined;
export type RouteHandler = (request: Request, url: URL) => Promise<Response>;
export type BoardRoutes = Record<string, RouteHandler>;

const MAX_BODY_BYTES = 16 * 1024 * 1024;
const KEEP_ALIVE_MS = 4000;
const JSON_HEADERS = { "content-type": "application/json; charset=utf-8" };

export function boardRoutes(service: BoardService, options: { authorFor: AuthorFor }): BoardRoutes {
  const author = (request: Request): string => {
    const name = options.authorFor(request);
    if (name === undefined) {
      throw new HttpError(401, "sign in as an author first");
    }
    return name;
  };

  return {
    bundle: (request) => bundleResponse(request),
    boards: (request, url) =>
      handle(async () => {
        if (request.method === "POST") {
          const body = await readJson(request);
          const id = await service.create(requireString(body, "title"), author(request));
          return json({ id }, 201);
        }
        const starredOnly = wantsStarredOnly(url);
        const limit = readListLimit(url);
        return json(starredOnly ? await service.listStarred(limit) : await service.list(limit));
      }),
    "library-items": (request, url) =>
      handle(async () => {
        if (request.method !== "GET") {
          throw new HttpError(405, "library-items only accepts GET");
        }
        return json(await service.libraryItems(readLibraryLimit(url), wantsStarredOnly(url)));
      }),
    star: (request) =>
      handle(async () => {
        requirePost(request, "star");
        author(request);
        const body = await readJson(request);
        const id = requireString(body, "id");
        const starred = requireFlag(body, "starred");
        await service.setStarred(id, starred);
        return json({ id, starred });
      }),
    delete: (request) =>
      handle(async () => {
        requirePost(request, "delete");
        author(request);
        const body = await readJson(request);
        const id = requireString(body, "id");
        await service.deleteBoard(id);
        return json({ id });
      }),
    board: (request, url) =>
      handle(async () => {
        const who = author(request);
        const id = requireParam(url, "id");
        const board = await service.read(id);
        const conflicts = await service.openConflicts(id);
        return json({ ...board, conflicts, you: who });
      }),
    save: (request) =>
      handle(async () => {
        const who = author(request);
        const body = await readJson(request);
        const id = requireString(body, "id");
        const baseRev = requireInteger(body, "baseRev");
        const changed = requireArray(body, "changed") as BoardElement[];
        const base = optionalArray(body, "base") as BoardElement[] | undefined;
        const key = requireString(body, "key");
        await service.save(id, { baseRev, author: who, changed, base, key });
        return json(await changesAnswer(service, id, baseRev, changed.map((element) => element.id)));
      }),
    preview: (request, url) =>
      handle(async () => {
        const id = requireParam(url, "id");
        const picture = await service.preview(id, readPreviewRev(url));
        return new Response(picture.svg, { headers: previewHeaders(picture.current) });
      }),
    changes: (request, url) =>
      handle(async () => {
        author(request);
        const id = requireParam(url, "id");
        const since = Number(requireParam(url, "since"));
        if (!Number.isInteger(since)) {
          throw new HttpError(400, "since must be a whole number");
        }
        return json(await changesAnswer(service, id, since));
      }),
    resolve: (request) =>
      handle(async () => {
        const who = author(request);
        const body = await readJson(request);
        const conflictId = requireInteger(body, "conflictId");
        const choice = requireString(body, "choice");
        if (choice !== "mine" && choice !== "kept") {
          throw new HttpError(400, 'choice must be "mine" or "kept"');
        }
        return json(await service.resolveConflict(conflictId, choice, who));
      }),
    events: (request, url) =>
      handle(async () => {
        author(request);
        return eventStream(service, requireParam(url, "id"), request);
      }),
  };
}

function requirePost(request: Request, name: string): void {
  if (request.method !== "POST") {
    throw new HttpError(405, `${name} only accepts POST`);
  }
}

async function changesAnswer(service: BoardService, id: string, since: number, alsoIds?: readonly string[]) {
  const changes = await service.changesSince(id, since, alsoIds);
  const conflicts = await service.openConflicts(id);
  return { rev: changes.rev, elements: changes.elements, conflicts };
}

async function handle(work: () => Promise<Response>): Promise<Response> {
  try {
    return await work();
  } catch (error) {
    if (error instanceof BoardRefusal) {
      return json({ error: error.message, code: error.code }, 409);
    }
    if (error instanceof HttpError) {
      return json({ error: error.message }, error.status);
    }
    console.error(error);
    return json({ error: "internal error" }, 500);
  }
}

function json(value: unknown, status = 200): Response {
  return new Response(JSON.stringify(value), { status, headers: JSON_HEADERS });
}

async function readJson(request: Request): Promise<Record<string, unknown>> {
  const declared = Number(request.headers.get("content-length") ?? 0);
  if (declared > MAX_BODY_BYTES) {
    throw new HttpError(413, "request body is over 16 MiB");
  }
  const text = await request.text();
  if (text.length > MAX_BODY_BYTES) {
    throw new HttpError(413, "request body is over 16 MiB");
  }
  try {
    const parsed: unknown = JSON.parse(text);
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
      throw new HttpError(400, "body must be a JSON object");
    }
    return parsed as Record<string, unknown>;
  } catch (error) {
    if (error instanceof HttpError) {
      throw error;
    }
    throw new HttpError(400, "body is not valid JSON");
  }
}

function requireString(body: Record<string, unknown>, key: string): string {
  const value = body[key];
  if (typeof value !== "string") {
    throw new HttpError(400, `${key} must be a string`);
  }
  return value;
}

function requireInteger(body: Record<string, unknown>, key: string): number {
  const value = body[key];
  if (typeof value !== "number" || !Number.isInteger(value)) {
    throw new HttpError(400, `${key} must be a whole number`);
  }
  return value;
}

function requireArray(body: Record<string, unknown>, key: string): unknown[] {
  const value = body[key];
  if (!Array.isArray(value)) {
    throw new HttpError(400, `${key} must be a list`);
  }
  return value;
}

function optionalArray(body: Record<string, unknown>, key: string): unknown[] | undefined {
  return body[key] === undefined ? undefined : requireArray(body, key);
}

function requireParam(url: URL, key: string): string {
  const value = url.searchParams.get(key);
  if (!value) {
    throw new HttpError(400, `${key} is required`);
  }
  return value;
}

type Bundle = { etag: string; bytes: ArrayBuffer };
let bundleCache: Promise<Bundle> | undefined;

function loadBundle(): Promise<Bundle> {
  bundleCache ??= Bun.file(BUNDLE_PATH)
    .arrayBuffer()
    .then((bytes) => ({ etag: `"${Bun.hash(bytes).toString(16)}"`, bytes }));
  return bundleCache;
}

async function bundleResponse(request: Request): Promise<Response> {
  const bundle = await loadBundle();
  if (request.headers.get("if-none-match") === bundle.etag) {
    return new Response(null, { status: 304, headers: { etag: bundle.etag } });
  }
  return new Response(bundle.bytes, {
    headers: {
      "content-type": "text/javascript; charset=utf-8",
      etag: bundle.etag,
      "cache-control": "no-cache",
    },
  });
}

function eventStream(service: BoardService, boardId: string, request: Request): Response {
  const encoder = new TextEncoder();
  let streamController: ReadableStreamDefaultController<Uint8Array> | undefined;
  let stopWatching: (() => void) | undefined;
  let keepAlive: ReturnType<typeof setInterval> | undefined;
  let closed = false;

  const send = (text: string) => {
    if (closed) {
      return;
    }
    try {
      streamController?.enqueue(encoder.encode(text));
    } catch {
      close();
    }
  };
  const close = () => {
    if (closed) {
      return;
    }
    closed = true;
    stopWatching?.();
    clearInterval(keepAlive);
  };
  const listener: WatchListener = {
    onRevision: (rev) => send(`data: ${JSON.stringify({ rev })}\n\n`),
    onGone: () => {
      send(`data: ${JSON.stringify({ gone: true })}\n\n`);
      close();
      endStream();
    },
  };
  const endStream = () => {
    try {
      streamController?.close();
    } catch {
      // The reader already left.
    }
  };

  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      streamController = controller;
      stopWatching = service.watch(boardId, listener);
      if (!closed) {
        keepAlive = setInterval(() => send(": keep-alive\n\n"), KEEP_ALIVE_MS);
      }
    },
    cancel() {
      close();
    },
  });
  request.signal.addEventListener("abort", close);
  return new Response(body, {
    headers: {
      "content-type": "text/event-stream",
      "cache-control": "no-cache",
      connection: "keep-alive",
    },
  });
}
