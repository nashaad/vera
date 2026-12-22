import { afterAll, describe, expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { boardCountQuery, boardSummaryQuery, listSummaries, openBoardStore } from "../store";
import { localBoardService } from "../service";
import type { BoardElement } from "../core/types";
import { removeScratchFiles, scratchPath } from "./scratch";

afterAll(removeScratchFiles);

// Each drawing is large, so the list and preview must not read a drawing's JSON to answer.
const BOARDS = Number(process.env.WB_LARGE_BOARDS ?? 300);
const BOARD_BYTES = Number(process.env.WB_LARGE_BYTES ?? 256 * 1024);
const ELEMENT_BYTES = 600;
const LIMIT_MS = 50;
const PAGE = 200;
const FILL_TIMEOUT_MS = 120_000;

function largeDrawing(seed: number): BoardElement[] {
  const count = Math.ceil(BOARD_BYTES / (ELEMENT_BYTES + 150));
  const note = "x".repeat(ELEMENT_BYTES);
  return Array.from({ length: count }, (_, index) => ({
    id: `b${seed}-e${index}`,
    type: "rectangle",
    x: index * 12,
    y: seed,
    width: 10,
    height: 10,
    angle: 0,
    isDeleted: false,
    customData: note,
  })) as unknown as BoardElement[];
}

function planOf(path: string, sql: string, ...params: number[]): string {
  const db = new Database(path, { readonly: true });
  const rows = db.query<{ detail: string }, number[]>(`EXPLAIN QUERY PLAN ${sql}`).all(...params);
  db.close();
  return rows.map((row) => row.detail).join(" | ");
}

function median(run: () => unknown): number {
  const samples: number[] = [];
  for (let attempt = 0; attempt < 5; attempt += 1) {
    const started = performance.now();
    run();
    samples.push(performance.now() - started);
  }
  return samples.sort((a, b) => a - b)[2];
}

describe(`library over ${BOARDS} drawings of ${Math.round(BOARD_BYTES / 1024)} KB`, () => {
  test(
    "list, count and preview stay fast and never scan the boards table",
    async () => {
      const path = scratchPath("library-large");
      const store = openBoardStore(path);
      const service = localBoardService(store, path);
      const ids: string[] = [];
      for (let index = 0; index < BOARDS; index += 1) {
        const id = await service.create(`Large ${index}`, "person");
        await service.save(id, { baseRev: 1, author: "person", changed: largeDrawing(index), key: crypto.randomUUID() });
        ids.push(id);
      }
      const filled = new Database(path, { readonly: true });
      const bytes = filled.query<{ size: number }, []>("SELECT page_count * page_size AS size FROM pragma_page_count, pragma_page_size").get()?.size ?? 0;
      filled.close();

      const reader = new Database(path, { readonly: true });
      const timings: Record<string, number> = {};
      const starredCounts = [0, 5, Math.floor(BOARDS / 2)];
      let starredSoFar = 0;
      timings["list all"] = median(() => store.list(PAGE));
      for (const target of starredCounts) {
        for (; starredSoFar < target; starredSoFar += 1) {
          await service.setStarred(ids[starredSoFar], true);
        }
        timings[`list starred (${target} starred)`] = median(() => store.listStarred(PAGE));
      }
      timings["library items, all"] = median(() => listSummaries(reader, false, PAGE, true));
      timings["library items, starred"] = median(() => listSummaries(reader, true, PAGE, true));
      timings["count"] = median(() => reader.query(boardCountQuery(true)).get());
      timings["one preview"] = median(() => store.preview(ids[BOARDS - 1]));

      const libraryPlan = planOf(path, boardSummaryQuery(false, true), PAGE);
      const starredPlan = planOf(path, boardSummaryQuery(true, true), PAGE);
      const countPlan = planOf(path, boardCountQuery(true));
      reader.close();
      service.close();
      store.close();

      console.log(`database size: ${(bytes / 1024 / 1024).toFixed(0)} MB`);
      for (const [step, ms] of Object.entries(timings)) {
        console.log(`${step}: ${ms.toFixed(2)} ms`);
      }
      console.log(`plan, library list: ${libraryPlan}`);
      console.log(`plan, starred library list: ${starredPlan}`);
      console.log(`plan, starred count: ${countPlan}`);

      for (const [step, ms] of Object.entries(timings)) {
        expect(ms, step).toBeLessThan(LIMIT_MS);
      }
      for (const plan of [libraryPlan, starredPlan]) {
        expect(plan).toContain("board_cards USING INDEX");
        expect(plan).not.toContain("SCAN boards");
        expect(plan).not.toContain("TEMP B-TREE");
      }
      expect(libraryPlan).toContain("board_cards_recent");
      expect(starredPlan).toContain("board_cards_starred_recent");
    },
    FILL_TIMEOUT_MS,
  );
});
