import { join } from "node:path";
import type { Op } from "./core/types";
import { describeBoard } from "./core/describe";
import { BoardRefusal } from "./core/types";
import { openBoardStore } from "./store";
import { localBoardService, prepareDataFile } from "./service";
import type { BoardService } from "./service";

const AGENT_AUTHOR = "agent";

type Args = { boardId: string; opsText?: string; baseRev?: number; dataPath: string };

function parseArgs(argv: string[]): Args {
  const positional: string[] = [];
  let baseRev: number | undefined;
  let dataPath = join(import.meta.dir, "out/boards.sqlite");
  for (let index = 0; index < argv.length; index += 1) {
    if (argv[index] === "--base") {
      baseRev = Number(argv[index + 1]);
      index += 1;
    } else if (argv[index] === "--data") {
      dataPath = argv[index + 1];
      index += 1;
    } else {
      positional.push(argv[index]);
    }
  }
  if (positional.length === 0) {
    throw new Error("usage: agent.ts <boardId> ['<json ops>'] [--base <rev>] [--data <file>]");
  }
  return { boardId: positional[0], opsText: positional[1], baseRev, dataPath };
}

function parseOps(text: string): Op[] {
  const parsed: unknown = JSON.parse(text);
  if (!Array.isArray(parsed)) {
    throw new Error("ops must be a JSON array");
  }
  return parsed as Op[];
}

async function listBoard(service: BoardService, boardId: string): Promise<void> {
  const board = await service.read(boardId);
  console.log(describeBoard(board.elements, board.title, board.rev).text);
}

async function applyOps(service: BoardService, args: Args, ops: Op[]): Promise<void> {
  const baseRev = args.baseRev ?? (await service.read(args.boardId)).rev;
  const result = await service.patch(args.boardId, { baseRev, author: AGENT_AUTHOR, ops });
  console.log(`rev ${result.rev}`);
  if (result.createdIds.length > 0) {
    console.log(`created ${result.createdIds.join(" ")}`);
  }
  for (const conflict of result.conflicts) {
    console.log(`conflict ${conflict.id} ${conflict.elementId} ${conflict.field}`);
  }
}

async function main(): Promise<void> {
  const args = parseArgs(Bun.argv.slice(2));
  prepareDataFile(args.dataPath);
  const store = openBoardStore(args.dataPath);
  const service = localBoardService(store, args.dataPath);
  try {
    if (args.opsText === undefined) {
      await listBoard(service, args.boardId);
    } else {
      await applyOps(service, args, parseOps(args.opsText));
    }
  } finally {
    store.close();
  }
}

try {
  await main();
} catch (error) {
  if (error instanceof BoardRefusal) {
    console.error(`refused ${error.code}: ${error.message}`);
  } else {
    console.error(error instanceof Error ? error.message : error);
  }
  process.exit(1);
}
