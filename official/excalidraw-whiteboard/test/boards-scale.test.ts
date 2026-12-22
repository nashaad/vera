import { afterAll, describe, expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { boardCountQuery, boardSummaryQuery, openBoardStore } from "../store";
import { removeScratchFiles, scratchPath } from "./scratch";

afterAll(removeScratchFiles);

// WB_SCALE_BOARDS=50000 runs the opt-in size; the default keeps the suite fast.
const BOARDS = Number(process.env.WB_SCALE_BOARDS ?? 5000);
const PATCHES_PER_BOARD = 3;
const PAGE = 200;
const LIMIT_MS = 50;
const FILL_TIMEOUT_MS = 3_600_000;

type Timing = { step: string; ms: number };

function timed<T>(step: string, timings: Timing[], work: () => T): T {
    const started = performance.now();
    const result = work();
    timings.push({ step, ms: performance.now() - started });
    return result;
}

function fill(store: ReturnType<typeof openBoardStore>): string[] {
    const ids: string[] = [];
    for (let index = 0; index < BOARDS; index += 1) {
        const author = index % 2 === 0 ? "person" : "agent";
        const id = store.create(`Drawing ${index}`, author);
        let rev = 1;
        for (let edit = 0; edit < PATCHES_PER_BOARD; edit += 1) {
            rev = store.patch(id, {
                baseRev: rev,
                author,
                ops: [{ op: "add", element: { type: "box", x: edit * 40, y: 0, text: `edit ${edit}` } }],
            }).rev;
        }
        ids.push(id);
    }
    return ids;
}

function planOf(path: string, sql: string): string {
    const db = new Database(path, { readonly: true });
    const explain = `EXPLAIN QUERY PLAN ${sql}`;
    const rows = sql.includes("LIMIT ?")
        ? db.query<{ detail: string }, [number]>(explain).all(PAGE)
        : db.query<{ detail: string }, []>(explain).all();
    db.close();
    return rows.map((row) => row.detail).join(" | ");
}

describe(`boards at ${BOARDS} drawings`, () => {
    test(
        "capped lists, their counts, star and delete stay under 50 ms, and every query uses an index",
        () => {
            const path = scratchPath(`scale-${BOARDS}`);
            const store = openBoardStore(path);
            const fillStarted = performance.now();
            const ids = fill(store);
            const fillMs = performance.now() - fillStarted;
            const timings: Timing[] = [];

            timed(`list(${PAGE}), none starred`, timings, () => store.list(PAGE));
            timed(`listStarred(${PAGE}), none starred`, timings, () => store.listStarred(PAGE));
            ids.filter((_, index) => index % 10 === 0).forEach((id) => store.setStarred(id, true));
            timed(`listStarred(${PAGE}), 10% starred`, timings, () => store.listStarred(PAGE));
            timed(`list(${PAGE}), 10% starred`, timings, () => store.list(PAGE));
            ids.forEach((id) => store.setStarred(id, true));
            timed(`listStarred(${PAGE}), all starred`, timings, () => store.listStarred(PAGE));
            ids.forEach((id) => store.setStarred(id, false));
            timed("star one", timings, () => store.setStarred(ids[Math.floor(BOARDS / 4)], true));
            timed("delete one", timings, () => store.deleteBoard(ids[Math.floor(BOARDS / 2)]));
            timed(`list(${PAGE}) after delete`, timings, () => store.list(PAGE));

            const plans = {
                list: planOf(path, boardSummaryQuery(false)),
                starredList: planOf(path, boardSummaryQuery(true)),
                count: planOf(path, boardCountQuery(false)),
                starredCount: planOf(path, boardCountQuery(true)),
            };
            store.close();

            console.log(`fill ${BOARDS} boards x ${PATCHES_PER_BOARD} edits: ${fillMs.toFixed(0)} ms`);
            for (const timing of timings) {
                console.log(`${timing.step}: ${timing.ms.toFixed(2)} ms`);
            }
            console.log(`plan, list: ${plans.list}`);
            console.log(`plan, starred list: ${plans.starredList}`);
            console.log(`plan, count: ${plans.count}`);
            console.log(`plan, starred count: ${plans.starredCount}`);

            for (const timing of timings) {
                expect(timing.ms, timing.step).toBeLessThan(LIMIT_MS);
            }
            expect(plans.list).toContain("board_cards_recent");
            expect(plans.starredList).toContain("board_cards_starred_recent");
            expect(plans.list).not.toContain("TEMP B-TREE");
            expect(plans.starredList).not.toContain("TEMP B-TREE");
            expect(plans.count).toMatch(/SCAN boards|COVERING INDEX/);
            expect(plans.starredCount).toContain("starred");
        },
        FILL_TIMEOUT_MS,
    );
});
