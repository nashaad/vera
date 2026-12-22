import { afterAll, describe, expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { drawPreview } from "../preview";
import { boardSummaryQuery, openBoardStore } from "../store";
import type { BoardElement } from "../core/types";
import { removeScratchFiles, scratchPath } from "./scratch";

afterAll(removeScratchFiles);

const DRAWING_ELEMENTS = 2000;
const OLD_BOARDS = 5000;
const PAGE = 200;
const PATCH_OPS = 200;

// A patch holds at most 200 ops, so the drawing is built in pages of that size.
function boxes(count: number, offset: number): { op: "add"; element: { type: "box"; x: number; y: number } }[] {
    return Array.from({ length: count }, (_, step) => {
        const index = offset + step;
        return { op: "add" as const, element: { type: "box" as const, x: (index % 50) * 20, y: Math.floor(index / 50) * 20 } };
    });
}

function time<T>(work: () => T): { result: T; ms: number } {
    const started = performance.now();
    const result = work();
    return { result, ms: performance.now() - started };
}

describe("preview cost at scale", () => {
    test("a patch on a 2,000-element drawing, with the preview work timed on its own", () => {
        const store = openBoardStore(scratchPath("preview-patch-2000"));
        const id = store.create("Big", "person");
        let rev = 1;
        for (let offset = 0; offset < DRAWING_ELEMENTS; offset += PATCH_OPS) {
            rev = store.patch(id, { baseRev: rev, author: "person", ops: boxes(PATCH_OPS, offset) }).rev;
        }
        const elements = store.read(id).elements as BoardElement[];

        const patch = time(() =>
            store.patch(id, {
                baseRev: rev,
                author: "person",
                ops: [{ op: "add", element: { type: "box", x: 0, y: 2000 } }],
            }),
        );
        const preview = time(() => drawPreview(elements));
        console.log(`patch on ${DRAWING_ELEMENTS} elements, preview included: ${patch.ms.toFixed(2)} ms`);
        console.log(`drawPreview alone on ${elements.length} elements: ${preview.ms.toFixed(2)} ms`);
        console.log(`patch without the preview step (measured patch minus drawPreview): ${(patch.ms - preview.ms).toFixed(2)} ms`);
        console.log(`picture size for ${elements.length} elements: ${preview.result.length} bytes`);
        store.close();
        expect(preview.result.split("<rect").length - 1).toBeLessThanOrEqual(300);
    });

    test("the backfill over 5,000 older boards, then the list plan and timing", () => {
        const path = scratchPath("preview-backfill-5000");
        const db = new Database(path, { create: true });
        db.exec(`
CREATE TABLE boards (id TEXT PRIMARY KEY, title TEXT NOT NULL, created_by TEXT NOT NULL, rev INTEGER NOT NULL, elements TEXT NOT NULL, updated_at INTEGER NOT NULL DEFAULT 0, starred INTEGER NOT NULL DEFAULT 0);
CREATE TABLE revisions (board_id TEXT NOT NULL, rev INTEGER NOT NULL, author TEXT NOT NULL, base_rev INTEGER NOT NULL, created_at INTEGER NOT NULL, changes TEXT NOT NULL, PRIMARY KEY (board_id, rev));
`);
        const insert = db.query("INSERT INTO boards (id, title, created_by, rev, elements, updated_at) VALUES (?, ?, 'person', 1, ?, ?)");
        const threeShapes = JSON.stringify(
            [0, 1, 2].map((index) => ({ id: `s${index}`, type: "rectangle", x: index * 20, y: 0, width: 15, height: 15, angle: 0, isDeleted: false })),
        );
        db.transaction(() => {
            for (let index = 0; index < OLD_BOARDS; index += 1) {
                insert.run(`old-${index}`, `Old ${index}`, threeShapes, index + 1);
            }
        })();
        db.close();

        const opened = time(() => openBoardStore(path));
        const store = opened.result;
        const check = new Database(path, { readonly: true });
        const unfilled = check.query<{ total: number }, []>("SELECT COUNT(*) AS total FROM board_cards WHERE preview = ''").get()?.total ?? -1;
        const planRows = check.query<{ detail: string }, [number]>(`EXPLAIN QUERY PLAN ${boardSummaryQuery(false)}`).all(PAGE);
        check.close();
        const listed = time(() => store.list(PAGE));
        const picture = store.preview("old-42").svg;
        store.close();

        console.log(`open and backfill ${OLD_BOARDS} boards: ${opened.ms.toFixed(0)} ms`);
        console.log(`boards still without a preview: ${unfilled}`);
        console.log(`list(${PAGE}) after backfill: ${listed.ms.toFixed(2)} ms, ${listed.result.boards.length} rows, total ${listed.result.total}`);
        console.log(`plan, list: ${planRows.map((row) => row.detail).join(" | ")}`);
        expect(unfilled).toBe(0);
        expect(picture.split("<rect").length - 1).toBe(3);
        expect(planRows.map((row) => row.detail).join(" ")).toContain("board_cards_recent");
    });
});
