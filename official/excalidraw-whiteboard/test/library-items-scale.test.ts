import { afterAll, describe, expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { boardSummaryQuery, openBoardStore } from "../store";
import { localBoardService } from "../service";
import type { BoardService } from "../service";
import type { BoardElement } from "../core/types";
import { removeScratchFiles, scratchPath } from "./scratch";

afterAll(removeScratchFiles);

// WB_SCALE_BOARDS=50000 runs the opt-in size; the default keeps the suite fast.
const BOARDS = Number(process.env.WB_SCALE_BOARDS ?? 5000);
const EDITS_PER_BOARD = 3;
const LIMITS = [48, 200];
const LIMIT_MS = 50;
const FILL_TIMEOUT_MS = 3_600_000;

type Timing = { step: string; ms: number };

async function timed<T>(step: string, timings: Timing[], work: () => Promise<T>): Promise<T> {
    const started = performance.now();
    const result = await work();
    timings.push({ step, ms: performance.now() - started });
    return result;
}

async function fill(service: BoardService): Promise<string[]> {
    const ids: string[] = [];
    for (let index = 0; index < BOARDS; index += 1) {
        const author = index % 2 === 0 ? "person" : "agent";
        const id = await service.create(`Drawing ${index}`, author);
        let rev = 1;
        for (let edit = 0; edit < EDITS_PER_BOARD; edit += 1) {
            const changed = [{ id: `e${edit}`, type: "box", x: edit * 40, y: 0, width: 30, height: 30, isDeleted: false, angle: 0 }] as unknown as BoardElement[];
            rev = (await service.save(id, { baseRev: rev, author, changed, key: crypto.randomUUID() })).rev;
        }
        ids.push(id);
    }
    return ids;
}

function planOf(path: string, sql: string): string {
    const db = new Database(path, { readonly: true });
    const rows = db.query<{ detail: string }, [number]>(`EXPLAIN QUERY PLAN ${sql}`).all(LIMITS[0]);
    db.close();
    return rows.map((row) => row.detail).join(" | ");
}

describe(`library items at ${BOARDS} drawings`, () => {
    test(
        "library-items at 48 and 200, all and starred, stay under 50 ms and use the boards indexes",
        async () => {
            const path = scratchPath(`library-scale-${BOARDS}`);
            const store = openBoardStore(path);
            const service = localBoardService(store, path);
            const fillStarted = performance.now();
            const ids = await fill(service);
            const starredTotal = Math.ceil(BOARDS / 2);
            for (const [index, id] of ids.entries()) {
                if (index % 2 === 0) await service.setStarred(id, true);
            }
            const fillMs = performance.now() - fillStarted;
            const timings: Timing[] = [];

            for (const limit of LIMITS) {
                const answer = await timed(`libraryItems(${limit})`, timings, () => service.libraryItems(limit, false));
                expect(answer.items).toHaveLength(limit);
                expect(answer.total).toBe(BOARDS);
                const starred = await timed(`libraryItems(${limit}, starred)`, timings, () => service.libraryItems(limit, true));
                expect(starred.items).toHaveLength(limit);
                expect(starred.items.every((item) => item.starred)).toBe(true);
                expect(starred.total).toBe(starredTotal);
            }
            const plan = planOf(path, boardSummaryQuery(false));
            const starredPlan = planOf(path, boardSummaryQuery(true));
            service.close();
            store.close();

            console.log(`fill ${BOARDS} boards x ${EDITS_PER_BOARD} saves: ${fillMs.toFixed(0)} ms`);
            for (const timing of timings) {
                console.log(`${timing.step}: ${timing.ms.toFixed(2)} ms`);
            }
            console.log(`plan, library list: ${plan}`);
            console.log(`plan, starred library list: ${starredPlan}`);

            for (const timing of timings) {
                expect(timing.ms, timing.step).toBeLessThan(LIMIT_MS);
            }
            expect(plan).toContain("board_cards_recent");
            expect(plan).not.toContain("TEMP B-TREE");
            expect(starredPlan).toContain("board_cards_starred_recent");
            expect(starredPlan).not.toContain("TEMP B-TREE");
        },
        FILL_TIMEOUT_MS,
    );
});
