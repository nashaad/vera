import { join } from "node:path";
import { openBoardStore } from "../store";
import type { BoardStore } from "../store";
import { localBoardService } from "../service";
import type { BoardService } from "../service";

export const DATA_FILE = "whiteboards.sqlite";
export const PAGE_AUTHOR = "person";
export const TOOL_AUTHOR = "agent";

export type OpenBoards = { store: BoardStore; service: BoardService };

export function openBoards(profileDir: string): OpenBoards {
    const path = join(profileDir, DATA_FILE);
    const store = openBoardStore(path);
    return { store, service: localBoardService(store, path) };
}
