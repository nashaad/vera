import type { BoardElement, Op } from "../core/types";
import { BoardRefusal } from "../core/types";
import { localBoardService } from "../service";
import type { BoardService } from "../service";
import { openBoardStore } from "../store";
import type { PatchInput } from "../store";
import {
  HttpError,
  optionalElements,
  optionalKey,
  readJsonBody,
  requireAs,
  requireChoice,
  requireElements,
  requireOps,
  requireRevision,
  requireString,
  requireWholeNumber,
} from "./requests";
import type { Body } from "./requests";

export type Person = { name: string; canEdit: boolean };
export type People = Record<string, Person>;
export type StoreServer = { url: string; port: number; stop(): void };
export type StoreServerOptions = { dataPath: string; people: People; port: number };

const HOST = "127.0.0.1";
const HEARTBEAT_MS = 4000;
const JSON_HEADERS = { "content-type": "application/json; charset=utf-8" };

type Scope = { service: BoardService; request: Request; url: URL; params: Record<string, string>; person: Person };
type Handler = (scope: Scope) => Response | Promise<Response>;
type Route = { method: string; segments: string[]; write: boolean; run: Handler };

const ROUTES: Route[] = [
  route("GET", "/v1/boards", false, listBoards),
  route("POST", "/v1/boards", true, createBoard),
  route("GET", "/v1/boards/:id", false, readBoard),
  route("POST", "/v1/boards/:id/patch", true, patchBoard),
  route("POST", "/v1/boards/:id/save", true, saveBoard),
  route("GET", "/v1/boards/:id/changes", false, changesOf),
  route("GET", "/v1/boards/:id/conflicts", false, conflictsOf),
  route("GET", "/v1/boards/:id/events", false, watchBoard),
  route("POST", "/v1/conflicts/:conflictId/resolve", true, resolveConflict),
];

function route(method: string, path: string, write: boolean, run: Handler): Route {
  return { method, segments: path.split("/").slice(1), write, run };
}

export function startStoreServer(options: StoreServerOptions): StoreServer {
  const store = openBoardStore(options.dataPath);
  const service = localBoardService(store, options.dataPath);
  const people = new Map(Object.entries(options.people));
  const server = Bun.serve({
    hostname: HOST,
    port: options.port,
    idleTimeout: 255,
    fetch: (request) => handle(request, service, people),
  });
  return {
    url: `http://${HOST}:${server.port}`,
    port: server.port ?? options.port,
    stop() {
      server.stop(true);
      service.close();
      store.close();
    },
  };
}

async function handle(request: Request, service: BoardService, people: Map<string, Person>): Promise<Response> {
  const url = new URL(request.url);
  const match = matchRoute(request.method, url.pathname);
  if (!match) {
    return json({ error: "no such route" }, 404);
  }
  const person = personFor(request, people);
  if (!person) {
    return json({ error: "missing or unknown access key" }, 401);
  }
  if (match.route.write && !person.canEdit) {
    return json({ error: "this key is view-only" }, 403);
  }
  return runSafely(() => match.route.run({ service, request, url, params: match.params, person }));
}

function matchRoute(method: string, pathname: string): { route: Route; params: Record<string, string> } | undefined {
  const parts = pathname.split("/").slice(1);
  for (const candidate of ROUTES) {
    if (candidate.method !== method || candidate.segments.length !== parts.length) {
      continue;
    }
    const params: Record<string, string> = {};
    const fits = candidate.segments.every((segment, index) => {
      if (segment.startsWith(":")) {
        params[segment.slice(1)] = decodeURIComponent(parts[index]);
        return true;
      }
      return segment === parts[index];
    });
    if (fits) {
      return { route: candidate, params };
    }
  }
  return undefined;
}

function personFor(request: Request, people: Map<string, Person>): Person | undefined {
  const match = /^Bearer (.+)$/.exec(request.headers.get("authorization") ?? "");
  return match ? people.get(match[1]) : undefined;
}

// The author comes from the key and the request's "as" flag only; a name sent in the body is never read.
function authorOf(body: Body, person: Person): string {
  return requireAs(body) === "agent" ? `${person.name}'s agent` : person.name;
}

async function runSafely(work: () => Response | Promise<Response>): Promise<Response> {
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

async function listBoards(scope: Scope): Promise<Response> {
  return json(await scope.service.list());
}

async function createBoard(scope: Scope): Promise<Response> {
  const body = await readJsonBody(scope.request);
  const title = requireString(body, "title");
  const id = await scope.service.create(title, authorOf(body, scope.person));
  return json({ id }, 201);
}

async function readBoard(scope: Scope): Promise<Response> {
  return json(await scope.service.read(scope.params.id));
}

async function patchBoard(scope: Scope): Promise<Response> {
  const body = await readJsonBody(scope.request);
  const input: PatchInput = {
    baseRev: requireRevision(body, "baseRev"),
    author: authorOf(body, scope.person),
    ops: requireOps(body) as Op[],
    key: optionalKey(body),
  };
  return json(await scope.service.patch(scope.params.id, input));
}

// The reply carries every element the page sent in its stored form, plus all open conflicts.
async function saveBoard(scope: Scope): Promise<Response> {
  const body = await readJsonBody(scope.request);
  const id = scope.params.id;
  const baseRev = requireRevision(body, "baseRev");
  const changed = requireElements(body) as unknown as BoardElement[];
  const base = optionalElements(body, "base") as unknown as BoardElement[] | undefined;
  const result = await scope.service.save(id, {
    baseRev,
    author: authorOf(body, scope.person),
    changed,
    base,
    key: requireString(body, "key"),
  });
  const changes = await scope.service.changesSince(
    id,
    baseRev,
    changed.map((element) => element.id),
  );
  const conflicts = await scope.service.openConflicts(id);
  return json({ rev: changes.rev, createdIds: result.createdIds, elements: changes.elements, conflicts });
}

async function changesOf(scope: Scope): Promise<Response> {
  const since = requireWholeNumber(scope.url.searchParams.get("since"), "since");
  const also = scope.url.searchParams.getAll("also");
  return json(await scope.service.changesSince(scope.params.id, since, also));
}

async function conflictsOf(scope: Scope): Promise<Response> {
  return json(await scope.service.openConflicts(scope.params.id));
}

async function resolveConflict(scope: Scope): Promise<Response> {
  const body = await readJsonBody(scope.request);
  const conflictId = requireWholeNumber(scope.params.conflictId, "conflictId");
  const choice = requireChoice(body);
  return json(await scope.service.resolveConflict(conflictId, choice, authorOf(body, scope.person)));
}

// The current revision is written on connect, then each announced revision, then a heartbeat every 4 seconds.
function watchBoard(scope: Scope): Response {
  const encoder = new TextEncoder();
  const boardId = scope.params.id;
  let stopWatching: (() => void) | undefined;
  let heartbeat: ReturnType<typeof setInterval> | undefined;
  let closed = false;
  const close = () => {
    if (closed) {
      return;
    }
    closed = true;
    stopWatching?.();
    clearInterval(heartbeat);
  };
  const body = new ReadableStream<Uint8Array>({
    async start(controller) {
      const send = (text: string) => {
        if (closed) {
          return;
        }
        try {
          controller.enqueue(encoder.encode(text));
        } catch {
          close();
        }
      };
      stopWatching = scope.service.watch(boardId, (rev) => send(`data: ${JSON.stringify({ rev })}\n\n`));
      heartbeat = setInterval(() => send(": heartbeat\n\n"), HEARTBEAT_MS);
      const board = await scope.service.read(boardId);
      send(`data: ${JSON.stringify({ rev: board.rev })}\n\n`);
    },
    cancel() {
      close();
    },
  });
  scope.request.signal.addEventListener("abort", close);
  return new Response(body, {
    headers: { "content-type": "text/event-stream", "cache-control": "no-cache", connection: "keep-alive" },
  });
}

function json(value: unknown, status = 200): Response {
  return new Response(JSON.stringify(value), { status, headers: JSON_HEADERS });
}

function parseArgs(argv: string[]): { dataPath: string; peoplePath: string; port: number } {
  const flags = new Map<string, string>();
  for (let index = 0; index < argv.length; index += 2) {
    flags.set(argv[index].replace(/^--/, ""), argv[index + 1]);
  }
  const dataPath = flags.get("data");
  const peoplePath = flags.get("people");
  if (!dataPath || !peoplePath) {
    throw new Error("usage: store-server.ts --data <sqlite file> --people <people json> [--port <n>]");
  }
  return { dataPath, peoplePath, port: Number(flags.get("port") ?? 0) };
}

if (import.meta.main) {
  const args = parseArgs(Bun.argv.slice(2));
  const people = (await Bun.file(args.peoplePath).json()) as People;
  const server = startStoreServer({ dataPath: args.dataPath, people, port: args.port });
  console.log(JSON.stringify({ listening: server.url }));
  const shutdown = () => {
    server.stop();
    process.exit(0);
  };
  process.on("SIGTERM", shutdown);
  process.on("SIGINT", shutdown);
}
