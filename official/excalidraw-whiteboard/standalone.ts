import { join } from "node:path";
import { buildBundle } from "./build";
import { openBoardStore } from "./store";
import { boardRoutes } from "./routes";
import { localBoardService, prepareDataFile } from "./service";
import type { BoardService } from "./service";

const DEFAULT_AUTHOR = "person";
const AUTHOR_PATTERN = /^[A-Za-z0-9 _-]{1,40}$/;
const DEFAULT_BOARD_TITLE = "Board";
const BOARD_ID_PATTERN = /^[0-9a-f-]{36}$/;

type Options = { port: number; dataPath: string };

function parseOptions(argv: string[]): Options {
  let port = 4870;
  let dataPath = join(import.meta.dir, "out/boards.sqlite");
  for (let index = 0; index < argv.length; index += 1) {
    if (argv[index] === "--port") {
      port = Number(argv[index + 1]);
      index += 1;
    } else if (argv[index] === "--data") {
      dataPath = argv[index + 1];
      index += 1;
    }
  }
  return { port, dataPath };
}

function authorFromRequest(request: Request): string | undefined {
  const header = request.headers.get("x-board-author");
  const query = new URL(request.url).searchParams.get("as");
  const name = header ?? query ?? DEFAULT_AUTHOR;
  return AUTHOR_PATTERN.test(name) ? name : undefined;
}

async function firstBoardId(service: BoardService): Promise<string> {
  const list = await service.list(1);
  if (list.boards.length > 0) {
    return list.boards[0].id;
  }
  return service.create(DEFAULT_BOARD_TITLE, DEFAULT_AUTHOR);
}

function page(boardId: string, author: string): string {
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Board</title>
<style>
html, body, #board-root { height: 100%; margin: 0; }
body { background: #ffffff; }
@media (prefers-color-scheme: dark) { body { background: #121212; } }
</style>
</head>
<body>
<div id="board-root" data-api="/api" data-board-id="${boardId}" data-author="${author}"></div>
<script type="module" src="/api/bundle"></script>
</body>
</html>
`;
}

async function main(): Promise<void> {
  const options = parseOptions(Bun.argv.slice(2));
  await buildBundle(`http://127.0.0.1:${options.port}/missing-asset/`);
  prepareDataFile(options.dataPath);
  const store = openBoardStore(options.dataPath);
  const service = localBoardService(store, options.dataPath);
  const routes = boardRoutes(service, { authorFor: authorFromRequest });

  Bun.serve({
    hostname: "127.0.0.1",
    port: options.port,
    async fetch(request) {
      const url = new URL(request.url);
      if (url.pathname === "/") {
        const author = authorFromRequest(request) ?? DEFAULT_AUTHOR;
        const requested = url.searchParams.get("id");
        if (requested !== null && !BOARD_ID_PATTERN.test(requested)) {
          return new Response("bad board id", { status: 400 });
        }
        const boardId = requested ?? (await firstBoardId(service));
        return new Response(page(boardId, author), { headers: { "content-type": "text/html; charset=utf-8" } });
      }
      if (url.pathname.startsWith("/api/")) {
        const name = url.pathname.slice("/api/".length);
        const handler = Object.hasOwn(routes, name) ? routes[name] : undefined;
        if (!handler) {
          return new Response("not found", { status: 404 });
        }
        return handler(request, url);
      }
      return new Response("not found", { status: 404 });
    },
  });
  console.log(`board on http://127.0.0.1:${options.port}/ (data ${options.dataPath})`);
}

await main();
