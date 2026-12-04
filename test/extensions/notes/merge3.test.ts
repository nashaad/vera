import { describe, expect, test } from "bun:test";
import { lineDiff, wordDiff } from "../../../extensions/notes/core/diff.ts";
import { merge3 } from "../../../extensions/notes/core/merge3.ts";
import type { MergeFailure } from "../../../extensions/notes/core/merge3.ts";

describe("note diff and merge", () => {
    test("@core exposes line and word diffs", () => {
        expect(lineDiff("one\ntwo\n", "one\nthree\n").some((part) => part.removed && part.value === "two\n")).toBe(true);
        expect(wordDiff("one two", "one three").some((part) => part.added && part.value === "three")).toBe(true);
    });

    test("@core merges independent and adjacent paragraphs", () => {
        const base = "one\ntwo\nthree\nfour\n";
        const head = "one\nTWO\nthree\nfour\n";
        const mine = "one\ntwo\nTHREE\nfour\n";
        expect(merge3(base, mine, head)).toMatchObject({ ok: true, text: "one\nTWO\nTHREE\nfour\n", conflicts: [] });
    });

    test("@core keeps the head on overlapping paragraphs", () => {
        const base = "before\nThe launch is Friday.\nafter\n";
        const head = base.replace("Friday", "Monday");
        const mine = base.replace("Friday", "Tuesday");
        expect(merge3(base, mine, head)).toMatchObject({
            ok: true,
            text: head,
            conflicts: [{ kept: "The launch is Monday.", base: "The launch is Friday.", mine: "The launch is Tuesday.", suggested: null }],
        });
    });

    test("@core suggests only clean word merges", () => {
        const base = "Launch on Friday";
        const head = "Launch on Monday";
        const mine = "Launch on Friday with toast";
        expect(merge3(base, mine, head)).toMatchObject({
            ok: true,
            text: head,
            conflicts: [{ kept: head, base, mine, suggested: "Launch on Monday with toast" }],
        });
        const punctuationBase = "The launch is Friday.";
        const comma = merge3(punctuationBase, "The launch is Friday, pending legal.", "The launch is Monday.");
        const sentence = merge3(punctuationBase, "The launch is Friday. Pending legal.", "The launch is Monday.");
        expect(comma.ok && comma.conflicts[0]?.suggested).toBeNull();
        expect(sentence.ok && sentence.conflicts[0]?.suggested).toBe("The launch is Monday. Pending legal.");
        const concurrentWords = merge3("A", "A mine", "A head");
        expect(concurrentWords.ok && concurrentWords.conflicts[0]?.suggested).toBeNull();
    });

    test("@core retries an identical save without duplicate inserts or conflicts", () => {
        const base = "# T\n\nalpha\n\nbeta\n";
        const inserted = "# T\n\nalpha\n\nnew line\n\nbeta\n";
        expect(merge3(base, inserted, inserted)).toMatchObject({ ok: true, text: inserted, conflicts: [] });
        const changed = base.replace("alpha", "alpha fixed");
        expect(merge3(base, changed, changed)).toMatchObject({ ok: true, text: changed, conflicts: [] });
    });

    test("@core takes shared hunks once while merging other edits", () => {
        const base = "alpha\nbeta\ngamma\ndelta\n";
        const head = "alpha fixed\nnew line\nbeta\ngamma\ndelta\nhead\n";
        const mine = "alpha fixed\nnew line\nbeta\nmine\ngamma\ndelta\n";
        expect(merge3(base, mine, head)).toMatchObject({
            ok: true, text: "alpha fixed\nnew line\nbeta\nmine\ngamma\ndelta\nhead\n", conflicts: [],
        });
    });

    test("@core keeps both same-point inserts in head-first order", () => {
        expect(merge3("one\ntwo\n", "one\nMINE\ntwo\n", "one\nHEAD\ntwo\n"))
            .toMatchObject({ ok: true, text: "one\nHEAD\nMINE\ntwo\n", conflicts: [] });
    });

    test("@core keeps distinct same-text inserts with different IDs", () => {
        expect(merge3("start\n", "start\nsame ^mine\n", "start\nsame ^head\n")).toMatchObject({
            ok: true, text: "start\nsame ^head\nsame ^mine\n", conflicts: [],
            ids: { aliases: [], deletedIds: [] },
        });
    });

    test("@core locates conflicts after earlier merged inserts", () => {
        const base = "Start\nMiddle\nTarget ^id\nEnd\n";
        const mine = "Start\nAdded\nMiddle\nTarget mine ^id\nEnd\n";
        const head = "Start\nMiddle\nTarget head ^id\nEnd\n";
        expect(merge3(base, mine, head)).toMatchObject({
            ok: true, text: "Start\nAdded\nMiddle\nTarget head ^id\nEnd\n",
            conflicts: [{ at: 3, id: "id", kept: "Target head ^id", base: "Target ^id", mine: "Target mine ^id" }],
        });
    });

    test("@core counts restored standalone ID lines before conflicts", () => {
        const base = "One\n\nTarget ^t\n";
        const mine = "One\n\n^id\n\nTarget mine ^t\n";
        const head = "One\n\nTarget head ^t\n";
        expect(merge3(base, mine, head)).toMatchObject({
            ok: true, text: "One\n\n^id\n\nTarget head ^t\n",
            conflicts: [{ at: 4, id: "t", kept: "Target head ^t" }],
        });
        expect(merge3(
            "> Quote\n\n^id\n\nTail\n",
            "> Quote mine\n\n^id\n\nTail\n",
            "> Quote head\n\n^id\n\nTail\n",
        )).toMatchObject({ ok: true, conflicts: [{ at: 0, id: "id", kept: "> Quote head" }] });
    });

    test("@core keeps adjacent inserts outside ID-bearing paragraph conflicts", () => {
        const base = "P0 ^p0\n\nP1 ^p1\n";
        const conflict = {
            id: "p0", kept: "P0 head ^p0", base: "P0 ^p0", mine: "P0 mine ^p0", suggested: null,
        };
        for (const side of ["head", "mine"] as const) {
            for (const position of ["before", "after"] as const) {
                const inserted = `${side} inserted`;
                const paragraph = (edit: string, includeInsert: boolean) => {
                    const first = `P0 ${edit} ^p0`;
                    const prefix = includeInsert && position === "before" ? `${inserted}\n\n` : "";
                    const suffix = includeInsert && position === "after" ? `\n\n${inserted}` : "";
                    return `${prefix}${first}${suffix}\n\nP1 ^p1\n`;
                };
                const head = paragraph("head", side === "head");
                const mine = paragraph("mine", side === "mine");
                const expected = position === "before"
                    ? `${inserted}\n\nP0 head ^p0\n\nP1 ^p1\n`
                    : `P0 head ^p0\n\n${inserted}\n\nP1 ^p1\n`;
                expect(merge3(base, mine, head)).toMatchObject({
                    ok: true,
                    text: expected,
                    conflicts: [{ ...conflict, at: position === "before" ? 2 : 0 }],
                    ids: { aliases: [], deletedIds: [], strippedIds: [], duplicates: [] },
                });
            }
        }
    });

    test("@core keeps adjacent inserts outside unmarked paragraph conflicts", () => {
        for (const newline of ["\n", "\r\n"]) {
            for (const separator of [newline, newline + newline]) {
                const text = (...paragraphs: string[]) => paragraphs.join(separator) + newline;
                for (const side of ["head", "mine"] as const) {
                    for (const position of ["before", "after"] as const) {
                        const inserted = `${side} inserted`;
                        const paragraph = (edit: string, includeInsert: boolean) => {
                            const values = [`A ${edit}`, "B"];
                            if (includeInsert) values.splice(position === "before" ? 0 : 1, 0, inserted);
                            return text(...values);
                        };
                        const head = paragraph("head", side === "head");
                        const mine = paragraph("mine", side === "mine");
                        const expected = position === "before"
                            ? text(inserted, "A head", "B") : text("A head", inserted, "B");
                        expect(merge3(text("A", "B"), mine, head)).toMatchObject({
                            ok: true,
                            text: expected,
                            conflicts: [{
                                at: position === "before" ? (separator === newline ? 1 : 2) : 0,
                                id: null, kept: "A head", base: "A", mine: "A mine", suggested: null,
                            }],
                            ids: { aliases: [], deletedIds: [], strippedIds: [], duplicates: [] },
                        });
                    }
                }
            }
        }
    });

    test("@core keeps both sides' inserts outside unmarked paragraph conflicts", () => {
        const base = "A\n\nB\n";
        for (const headPosition of ["before", "after"] as const) {
            for (const minePosition of ["before", "after"] as const) {
                const version = (edit: string, position: "before" | "after") => position === "before"
                    ? `${edit} insert\n\nA ${edit}\n\nB\n` : `A ${edit}\n\n${edit} insert\n\nB\n`;
                const prefix = [headPosition === "before" ? "head insert" : "", minePosition === "before" ? "mine insert" : ""].filter(Boolean);
                const suffix = [headPosition === "after" ? "head insert" : "", minePosition === "after" ? "mine insert" : ""].filter(Boolean);
                expect(merge3(base, version("mine", minePosition), version("head", headPosition))).toMatchObject({
                    ok: true,
                    text: [...prefix, "A head", ...suffix, "B"].join("\n\n") + "\n",
                    conflicts: [{ at: prefix.length * 2, id: null, kept: "A head", base: "A", mine: "A mine", suggested: null }],
                });
            }
        }
    });

    test("@core merges unmarked inserts beside one-sided and identical edits", () => {
        const base = "A\n\nB\n";
        const mine = "insert\n\nA mine\n\nB\n";
        expect(merge3(base, mine, "A mine\n\nB\n")).toMatchObject({ ok: true, text: mine, conflicts: [] });
        expect(merge3(base, "insert\n\nA\n\nB\n", "A head\n\nB\n")).toMatchObject({
            ok: true, text: "insert\n\nA head\n\nB\n", conflicts: [],
        });
        expect(merge3(base, mine, "A ^id\n\nB\n")).toMatchObject({
            ok: true, text: "insert\n\nA mine ^id\n\nB\n", conflicts: [],
            ids: { aliases: [], deletedIds: [], strippedIds: [], duplicates: [] },
        });
        expect(merge3(base, "A ^id\n\nB\n", "insert\n\nA head\n\nB\n")).toMatchObject({
            ok: true, text: "insert\n\nA head ^id\n\nB\n", conflicts: [],
            ids: { aliases: [], deletedIds: [], strippedIds: [], duplicates: [] },
        });
        expect(merge3(base, mine, "A\n\n^id\n\nB\n")).toMatchObject({
            ok: true, text: "insert\n\nA mine\n\n^id\n\nB\n", conflicts: [],
            ids: { aliases: [], deletedIds: [], strippedIds: [], duplicates: [] },
        });
    });

    test("@core merges ID-only changes to untouched repeated paragraphs beside unrelated inserts", () => {
        const base = "same\nsame\nthird\n";
        const mine = "same ^id\nsame\nthird\n";
        for (const head of ["insert\nsame\nsame\nthird changed\n", "same\nsame\nthird changed\ninsert\n"]) {
            expect(merge3(base, mine, head)).toMatchObject({
                ok: true, text: head.replace("same\n", "same ^id\n"), conflicts: [],
                ids: { aliases: [], deletedIds: [], strippedIds: [], duplicates: [] },
            });
        }
    });

    test("@core separates inserts around several unmarked paragraph conflicts", () => {
        for (const separator of ["\n", "\n\n"]) {
            const text = (...paragraphs: string[]) => paragraphs.join(separator) + "\n";
            const base = text("P0", "P1", "Tail");
            const mine = text("insert A", "P0 mine", "insert B", "P1 mine", "Tail");
            const head = text("P0 head", "P1 head", "Tail");
            expect(merge3(base, mine, head)).toMatchObject({
                ok: true,
                text: text("insert A", "P0 head", "insert B", "P1 head", "Tail"),
                conflicts: [
                    { at: separator.length, id: null, kept: "P0 head", base: "P0", mine: "P0 mine", suggested: null },
                    { at: 3 * separator.length, id: null, kept: "P1 head", base: "P1", mine: "P1 mine", suggested: null },
                ],
            });
        }
    });

    test("@core separates an unmarked conflict alongside marked paragraphs", () => {
        const base = "Pref ^pref\n\nA\n\nTail ^tail\n";
        const mine = "Pref ^pref\n\nintro ^new\n\nA mine\n\nTail ^tail\n";
        const head = "Pref ^pref\n\nA head\n\nTail ^tail\n";
        expect(merge3(base, mine, head)).toMatchObject({
            ok: true,
            text: "Pref ^pref\n\nintro ^new\n\nA head\n\nTail ^tail\n",
            conflicts: [{ at: 4, id: null, kept: "A head", base: "A", mine: "A mine", suggested: null }],
            ids: { aliases: [], deletedIds: [], strippedIds: [], duplicates: [] },
        });
    });

    test("@core separates unmarked inserts next to conflicting marked paragraphs", () => {
        const base = "X ^x\n\nA\n\nTail ^t\n";
        const mine = "X mine ^x\n\nmine insert\n\nA mine\n\nTail ^t\n";
        const head = "X head ^x\n\nA head\n\nTail ^t\n";
        expect(merge3(base, mine, head)).toMatchObject({
            ok: true,
            text: "X head ^x\n\nmine insert\n\nA head\n\nTail ^t\n",
            conflicts: [
                { at: 0, id: "x", kept: "X head ^x", base: "X ^x", mine: "X mine ^x", suggested: null },
                { at: 4, id: null, kept: "A head", base: "A", mine: "A mine", suggested: null },
            ],
            ids: { aliases: [], deletedIds: [], strippedIds: [], duplicates: [] },
        });
    });

    test("@core separates adjacent unmarked inserts at an unterminated end of note", () => {
        for (const newline of ["\n", "\r\n"]) {
            for (const separator of [newline, newline + newline]) {
                const text = (...paragraphs: string[]) => paragraphs.join(separator);
                for (const headInsert of [false, true]) {
                    for (const mineInsert of [false, true]) {
                        if (!headInsert && !mineInsert) continue;
                        const base = text("Start", "A");
                        const head = text("Start", "A head", ...(headInsert ? ["head insert"] : []));
                        const mine = text("Start", "A mine", ...(mineInsert ? ["mine insert"] : []));
                        expect(merge3(base, mine, head)).toMatchObject({
                            ok: true,
                            text: text("Start", "A head", ...(headInsert ? ["head insert"] : []), ...(mineInsert ? ["mine insert"] : [])),
                            conflicts: [{
                                at: separator === newline ? 1 : 2,
                                id: null, kept: "A head", base: "A", mine: "A mine", suggested: null,
                            }],
                        });
                    }
                }
            }
        }
    });

    test("@core keeps ambiguous unmarked inserts in the conflict", () => {
        const base = "Start\n\nA\n\nEnd\n";
        const ordinary = "Start\n\nA head\n\nEnd\n";
        for (const mine of ["A one\n\nA two", "X\n\nY", "A\n\nA mine"]) {
            expect(merge3(base, `Start\n\n${mine}\n\nEnd\n`, ordinary)).toMatchObject({
                ok: true,
                text: ordinary,
                conflicts: [{ at: 2, id: null, kept: "A head", base: "A", mine, suggested: null }],
            });
        }
        expect(merge3(base, "Start\n\nX\n\nY\n\nEnd\n", "Start\n\nA ^id\n\nEnd\n")).toMatchObject({
            ok: true,
            text: "Start\n\nA ^id\n\nEnd\n",
            conflicts: [{ at: 2, id: null, kept: "A ^id", base: "A", mine: "X\n\nY", suggested: null }],
            ids: { aliases: [], deletedIds: [], strippedIds: [], duplicates: [] },
        });
        expect(merge3(base, "Start\n\nA ^id\n\nEnd\n", "Start\n\nX\n\nY\n\nEnd\n")).toMatchObject({
            ok: true,
            text: "Start\n\nX\n\nY\n\nEnd\n",
            conflicts: [{ at: 2, id: "id", kept: "X\n\nY", base: "A", mine: "A ^id", suggested: null }],
            ids: { aliases: [], deletedIds: [], strippedIds: [], duplicates: [] },
        });
        for (const kept of ["A one\n\nA two", "X\n\nY"]) {
            const head = `Start\n\n${kept}\n\nEnd\n`;
            expect(merge3(base, "Start\n\nA mine\n\nEnd\n", head)).toMatchObject({
                ok: true,
                text: head,
                conflicts: [{ at: 2, id: null, kept, base: "A", mine: "A mine", suggested: null }],
            });
        }
    });

    test("@core keeps balanced insertions and deletions in an unmarked conflict", () => {
        const base = "Start\n\nA\n\nB\n\nEnd\n";
        const head = "Start\n\nA head\n\nB\n\nEnd\n";
        for (const changed of ["insert\n\nA mine", "A mine\n\ninsert", "X\n\nY"]) {
            expect(merge3(base, `Start\n\n${changed}\n\nEnd\n`, head)).toMatchObject({
                ok: true,
                text: head,
                conflicts: [{ at: 2, id: null, kept: "A head\n\nB", base: "A\n\nB", mine: changed, suggested: null }],
            });
        }
        const bothEdited = "Start\n\nA head\n\nB head\n\nEnd\n";
        for (const changed of ["insert\n\nA mine", "A mine\n\ninsert", "X\n\nY"]) {
            expect(merge3(base, `Start\n\n${changed}\n\nEnd\n`, bothEdited)).toMatchObject({
                ok: true,
                text: bothEdited,
                conflicts: [{ at: 2, id: null, kept: "A head\n\nB head", base: "A\n\nB", mine: changed, suggested: null }],
            });
        }
        const mine = "Start\n\nA mine\n\nB\n\nEnd\n";
        for (const changed of ["insert\n\nA head", "A head\n\ninsert", "X\n\nY"]) {
            const changedHead = `Start\n\n${changed}\n\nEnd\n`;
            expect(merge3(base, mine, changedHead)).toMatchObject({
                ok: true,
                text: changedHead,
                conflicts: [{ at: 2, id: null, kept: changed, base: "A\n\nB", mine: "A mine\n\nB", suggested: null }],
            });
        }
        expect(merge3("A\nB\n", "A\nY\n", "X\nB\n")).toMatchObject({
            ok: true, text: "X\nY\n", conflicts: [],
        });
    });

    test("@core keeps oversized unmarked matching ranges in a conflict", () => {
        const paragraphs = Array.from({ length: 92 }, (_, index) => `line${index}`);
        const base = paragraphs.join("\n") + "\n";
        const head = paragraphs.map((line) => `${line} head`).join("\n") + "\n";
        const mine = ["insert", ...paragraphs.map((line) => `${line} mine`)].join("\n") + "\n";
        expect(merge3(base, mine, head)).toMatchObject({
            ok: true,
            text: head,
            conflicts: [{
                at: 0, id: null, kept: head.slice(0, -1), base: base.slice(0, -1), mine: mine.slice(0, -1), suggested: null,
            }],
        });
    });

    test("@core retains unmarked inserts in conflicts against deletion", () => {
        const base = "Start\n\nA\n\nEnd\n";
        const deleted = "Start\n\nEnd\n";
        const edited = "Start\n\ninsert\n\nA mine\n\nEnd\n";
        expect(merge3(base, edited, deleted)).toMatchObject({
            ok: true, text: deleted,
            conflicts: [{ at: 2, id: null, kept: "", base: "A", mine: "insert\n\nA mine", suggested: null }],
        });
        const head = "Start\n\ninsert\n\nA head\n\nEnd\n";
        expect(merge3(base, deleted, head)).toMatchObject({
            ok: true, text: head,
            conflicts: [{ at: 2, id: null, kept: "insert\n\nA head", base: "A", mine: "", suggested: null }],
        });
        for (const newline of ["\n", "\r\n"]) {
            for (const ending of ["", newline]) {
                const separator = newline + newline;
                const lastBase = `Start${separator}A${ending}`;
                const lastDeleted = `Start${ending}`;
                const lastMine = `Start${separator}insert${separator}A mine${ending}`;
                const lastHead = `Start${separator}insert${separator}A head${ending}`;
                expect(merge3(lastBase, lastMine, lastDeleted)).toMatchObject({
                    ok: true, text: lastDeleted,
                    conflicts: [{ at: 1, id: null, kept: "", base: "A", mine: `insert${separator}A mine`, suggested: null }],
                });
                expect(merge3(lastBase, lastDeleted, lastHead)).toMatchObject({
                    ok: true, text: lastHead,
                    conflicts: [{ at: 2, id: null, kept: `insert${separator}A head`, base: "A", mine: "", suggested: null }],
                });
            }
        }
    });

    test("@core conflicts rather than assigning concurrent edits to unmarked duplicates", () => {
        const base = "same\n\nsame\n\nend\n";
        for (const mineIndex of [0, 1]) {
            for (const headIndex of [0, 1]) {
                const version = (edit: string, index: number) => {
                    const paragraphs = ["same", "same", "end"];
                    paragraphs[index] = `same ${edit}`;
                    return paragraphs.join("\n\n") + "\n";
                };
                const mine = version("mine", mineIndex);
                const head = version("head", headIndex);
                expect(merge3(base, mine, head)).toMatchObject({
                    ok: true, text: head,
                    conflicts: [{
                        at: 0, id: null, base: "same\n\nsame",
                        kept: head.slice(0, -"\n\nend\n".length),
                        mine: mine.slice(0, -"\n\nend\n".length), suggested: null,
                    }],
                });
            }
        }
    });

    test("@core keeps repeated unmarked paragraphs together in an adjacent conflict", () => {
        const base = "Start\n\nSame\n\nSame\n\nEnd\n";
        for (const inserted of ["head", "mine"] as const) {
            const version = (edit: string) => `Start\n\nSame\n\n${inserted === edit ? "insert\n\n" : ""}Same ${edit}\n\nEnd\n`;
            const head = version("head");
            const mine = version("mine");
            expect(merge3(base, mine, head)).toMatchObject({
                ok: true,
                text: head,
                conflicts: [{
                    at: 2, id: null, base: "Same\n\nSame",
                    kept: `Same\n\n${inserted === "head" ? "insert\n\n" : ""}Same head`,
                    mine: `Same\n\n${inserted === "mine" ? "insert\n\n" : ""}Same mine`,
                    suggested: null,
                }],
            });
        }
    });

    test("@core separates an adjacent copy of the original paragraph", () => {
        const base = "A ^id\n\nB\n";
        for (const side of ["head", "mine"] as const) {
            for (const position of ["before", "after"] as const) {
                const edited = (version: string, copy: boolean) => {
                    const prefix = copy && position === "before" ? "A\n\n" : "";
                    const suffix = copy && position === "after" ? "\n\nA" : "";
                    return `${prefix}A ${version} ^id${suffix}\n\nB\n`;
                };
                const head = edited("head", side === "head");
                const mine = edited("mine", side === "mine");
                const text = position === "before" ? "A\n\nA head ^id\n\nB\n" : "A head ^id\n\nA\n\nB\n";
                expect(merge3(base, mine, head)).toMatchObject({
                    ok: true,
                    text,
                    conflicts: [{
                        at: position === "before" ? 2 : 0, id: "id", kept: "A head ^id", base: "A ^id", mine: "A mine ^id", suggested: null,
                    }],
                    ids: { aliases: [], deletedIds: [], strippedIds: [], duplicates: [] },
                });
            }
        }
    });

    test("@core keeps adjacent inserts with identical paragraph edits", () => {
        const base = "A ^a\n\nB ^b\n";
        const mine = "intro\n\nA same ^a\n\nB ^b\n";
        const head = "A same ^a\n\nB ^b\n";
        expect(merge3(base, mine, head)).toMatchObject({
            ok: true,
            text: mine,
            conflicts: [],
            ids: { aliases: [], deletedIds: [], strippedIds: [], duplicates: [] },
        });
    });

    test("@core preserves CRLF when separating an adjacent insert", () => {
        const base = "P0 ^p0\r\n\r\nP1 ^p1\r\n";
        const mine = "insert\r\n\r\nP0 mine ^p0\r\n\r\nP1 ^p1\r\n";
        const head = "P0 head ^p0\r\n\r\nP1 ^p1\r\n";
        expect(merge3(base, mine, head)).toMatchObject({
            ok: true,
            text: "insert\r\n\r\nP0 head ^p0\r\n\r\nP1 ^p1\r\n",
            conflicts: [{ at: 2, id: "p0", kept: "P0 head ^p0", base: "P0 ^p0", mine: "P0 mine ^p0", suggested: null }],
            ids: { aliases: [], deletedIds: [], strippedIds: [], duplicates: [] },
        });
    });

    test("@core separates an insert from a conflicting repeated paragraph", () => {
        const base = "Same ^a\n\nSame ^b\n";
        const mine = "Same ^a\n\ninsert ^new\n\nSame mine ^b\n";
        const head = "Same ^a\n\nSame head ^b\n";
        expect(merge3(base, mine, head)).toMatchObject({
            ok: true,
            text: "Same ^a\n\ninsert ^new\n\nSame head ^b\n",
            conflicts: [{
                at: 4, id: "b", kept: "Same head ^b", base: "Same ^b", mine: "Same mine ^b", suggested: null,
            }],
            ids: { aliases: [], deletedIds: [], strippedIds: [], duplicates: [] },
        });
    });

    test("@core separates multiple inserts from their conflicting paragraphs", () => {
        for (const separator of ["\n", "\n\n"]) {
            const text = (...paragraphs: string[]) => paragraphs.join(separator) + "\n";
            const base = text("P0 ^a", "P1 ^b", "P2 ^c");
            const mine = text("insert A", "P0 mine ^a", "insert B", "P1 mine ^b", "P2 ^c");
            const head = text("P0 head ^a", "P1 head ^b", "P2 ^c");
            const step = separator.length;
            expect(merge3(base, mine, head)).toMatchObject({
                ok: true,
                text: text("insert A", "P0 head ^a", "insert B", "P1 head ^b", "P2 ^c"),
                conflicts: [
                    { at: step, id: "a", kept: "P0 head ^a", base: "P0 ^a", mine: "P0 mine ^a", suggested: null },
                    { at: 3 * step, id: "b", kept: "P1 head ^b", base: "P1 ^b", mine: "P1 mine ^b", suggested: null },
                ],
                ids: { aliases: [], deletedIds: [], strippedIds: [], duplicates: [] },
            });
        }
    });

    test("@core separates both sides' inserts and keeps standalone paragraph IDs", () => {
        const base = "P0\n\n^p0\n\nP1 ^p1\n";
        const mine = "mine insert\n\nP0 mine\n\n^p0\n\nP1 ^p1\n";
        const head = "head insert\n\nP0 head\n\n^p0\n\nP1 ^p1\n";
        expect(merge3(base, mine, head)).toMatchObject({
            ok: true,
            text: "head insert\n\nmine insert\n\nP0 head\n\n^p0\n\nP1 ^p1\n",
            conflicts: [{
                at: 4, id: "p0", kept: "P0 head\n\n^p0", base: "P0\n\n^p0", mine: "P0 mine\n\n^p0", suggested: null,
            }],
            ids: { aliases: [], deletedIds: [], strippedIds: [], duplicates: [] },
        });
    });

    test("@core locates deleted conflicts and their base or incoming IDs", () => {
        const head = "Start\nTail\n";
        expect(merge3("Start\nLost ^old\nTail\n", "Start\nLost edit ^old\nTail\n", head)).toMatchObject({
            ok: true, text: head,
            conflicts: [{ at: 1, id: "old", kept: "", base: "Lost ^old", mine: "Lost edit ^old" }],
        });
        expect(merge3("Start\nLost\nTail\n", "Start\nLost edit ^new\nTail\n", head)).toMatchObject({
            ok: true, text: head,
            conflicts: [{ at: 1, id: "new", kept: "", base: "Lost", mine: "Lost edit ^new" }],
        });
        expect(merge3("Start\nLost\n", "Start\nLost edit\n", "Start\n")).toMatchObject({
            ok: true, text: "Start\n", conflicts: [{ at: 1, id: null, kept: "" }],
        });
    });

    test("@core locates a deletion after a restored standalone ID at the end", () => {
        for (const newline of ["\n", "\r\n"]) {
            const base = ["A", "", "B", ""].join(newline);
            const mine = ["A", "", "^id", "", "B mine", ""].join(newline);
            const head = ["A", "", ""].join(newline);
            const text = ["A", "", "^id"].join(newline);
            expect(merge3(base, mine, head)).toMatchObject({
                ok: true, text,
                conflicts: [{ at: 3, id: null, kept: "" }],
            });
        }
    });

    test("@core locates the second of two identical paragraphs by ID", () => {
        const base = "Same ^a\n\nSame ^b\n";
        const mine = "Same ^a\n\nSame mine ^b\n";
        const head = "Same ^a\n\nSame head ^b\n";
        expect(merge3(base, mine, head)).toMatchObject({
            ok: true, text: head,
            conflicts: [{ at: 2, id: "b", kept: "Same head ^b", base: "Same ^b", mine: "Same mine ^b" }],
        });
    });

    test("@core handles edit against delete in either direction", () => {
        expect(merge3("one\ntwo\n", "one\nTWO\n", "one\n")).toMatchObject({
            ok: true, text: "one\n", conflicts: [{ kept: "", base: "two", mine: "TWO", suggested: null }],
        });
        expect(merge3("one\ntwo\n", "one\n", "one\nTWO\n")).toMatchObject({
            ok: true, text: "one\nTWO\n", conflicts: [{ kept: "TWO", base: "two", mine: "", suggested: null }],
        });
    });

    test("@core preserves original bytes on no-op and unrelated merges", () => {
        for (const ending of ["", "\n", "\r\n"]) {
            const base = `船\talpha\r\nblank\r\nlast${ending}`;
            expect(merge3(base, base, base)).toMatchObject({ ok: true, text: base, conflicts: [] });
            const mine = base.replace("alpha", "omega");
            const head = base.replace("last", "最後");
            expect(merge3(base, mine, head)).toMatchObject({ ok: true, text: mine.replace("last", "最後"), conflicts: [] });
        }
    });

    test("@core merges paragraph IDs without creating an edit conflict", () => {
        const merged = merge3("Launch\n", "Launch tomorrow\n", "Launch ^head\n");
        expect(merged).toEqual({
            ok: true,
            text: "Launch tomorrow ^head\n",
            conflicts: [],
            ids: { aliases: [], deletedIds: [], strippedIds: [], duplicates: [] },
        });
        expect(merge3("Launch\n", "Launch ^mine\n", "Launch ^head\n")).toMatchObject({
            ok: true, text: "Launch ^head\n", conflicts: [],
            ids: { aliases: [{ id: "mine", target: "head" }] },
        });
    });

    test("@core preserves imported duplicate IDs through shifted edits", () => {
        const base = "One ^x\nTwo ^x\nThree\n";
        const head = `Intro\n${base}`;
        const mine = "One ^x\nTwo ^x\nChanged\n";
        expect(merge3(base, mine, head)).toMatchObject({
            ok: true, text: "Intro\nOne ^x\nTwo ^x\nChanged\n", conflicts: [],
            ids: { aliases: [], deletedIds: [], duplicates: ["x"] },
        });
    });

    test("@core does not conflict when a repeated paragraph only changes ID", () => {
        const base = "same ^a\nsame ^b\n";
        const mine = "same edited ^a\nsame ^b\n";
        const head = "same ^head\nsame ^b\n";
        expect(merge3(base, mine, head)).toMatchObject({
            ok: true, text: "same edited ^head\nsame ^b\n", conflicts: [],
            ids: { aliases: [{ id: "a", target: "head" }], deletedIds: [] },
        });
    });

    test("@core preserves identity when either identical paragraph is deleted", () => {
        const base = "same ^first\nsame ^second\nother\n";
        for (const [deleted, surviving] of [["first", "second"], ["second", "first"]]) {
            const mine = `same ^${surviving}\nother\n`;
            expect(merge3(base, mine, base)).toMatchObject({
                ok: true, text: mine, conflicts: [],
                ids: { aliases: [], deletedIds: [deleted] },
            });
        }
    });

    test("@core preserves IDs when an identical paragraph moves", () => {
        const base = "same ^first\nsame ^second\nother\n";
        for (const [moved, remaining] of [["first", "second"], ["second", "first"]]) {
            const mine = `same ^${remaining}\nother\nsame ^${moved}\n`;
            expect(merge3(base, mine, base)).toMatchObject({
                ok: true, text: mine, conflicts: [],
                ids: { aliases: [], deletedIds: [] },
            });
        }
    });

    test("@core tracks each ID in a run of identical paragraphs", () => {
        const ids = ["a", "b", "c", "d", "e"];
        const paragraph = (id: string) => `same ^${id}\n`;
        const base = ids.map(paragraph).join("") + "tail\n";
        for (const id of ids) {
            const remaining = ids.filter((value) => value !== id).map(paragraph).join("");
            expect(merge3(base, remaining + "tail\n", base)).toMatchObject({
                ok: true, text: remaining + "tail\n", conflicts: [], ids: { aliases: [], deletedIds: [id] },
            });
            expect(merge3(base, remaining + "tail\n" + paragraph(id), base)).toMatchObject({
                ok: true, text: remaining + "tail\n" + paragraph(id), conflicts: [],
                ids: { aliases: [], deletedIds: [] },
            });
        }
    });

    test("@core accepts one-sided ID removal from repeated paragraphs", () => {
        const base = "same ^a\nsame ^b\n";
        for (const mine of ["same\n", "same\nsame\n"]) {
            expect(merge3(base, mine, base)).toEqual({
                ok: true, text: mine, conflicts: [],
                ids: { aliases: [], deletedIds: ["a", "b"], strippedIds: [], duplicates: [] },
            });
        }
    });

    test("@core refuses ambiguous repeated identities only when both sides change the region", () => {
        const base = "same ^a\nsame ^b\ntail\n";
        const mine = "same\nsame\ntail\n";
        const head = "same edited ^a\nsame ^b\ntail\n";
        const failure: MergeFailure = {
            ok: false,
            error: "invalid_merge",
            failures: [{
                kind: "ambiguous_id",
                message: "Repeated paragraphs lost their IDs. Restore the paragraph IDs and retry.",
            }],
        };
        expect(merge3(base, mine, head)).toEqual(failure);
        expect(merge3(base, head, mine)).toEqual(failure);
        expect(merge3(base, mine, base.replace("tail", "changed"))).toMatchObject({
            ok: true, text: "same\nsame\nchanged\n", conflicts: [], ids: { deletedIds: ["a", "b"] },
        });
    });

    test("@core keeps duplicate identities across swaps and unrelated head edits", () => {
        const base = "Same ^a\n\nSame ^b\n";
        const head = `${base}\nHead\n`;
        expect(merge3(base, "Same ^b\n", head)).toMatchObject({
            ok: true, text: "Same ^b\n\nHead\n", conflicts: [],
            ids: { aliases: [], deletedIds: ["a"] },
        });
        expect(merge3(base, "Same ^a\n", head)).toMatchObject({
            ok: true, text: "Same ^a\n\nHead\n", conflicts: [],
            ids: { aliases: [], deletedIds: ["b"] },
        });
        expect(merge3(base, "Same ^b\n\nSame ^a\n", base)).toMatchObject({
            ok: true, text: "Same ^b\n\nSame ^a\n", conflicts: [],
            ids: { aliases: [], deletedIds: [] },
        });
        expect(merge3(base, "Same ^b\n\nSame ^a\n", head)).toMatchObject({
            ok: true, text: "Same ^b\n\nHead\n\nSame ^a\n", conflicts: [],
            ids: { aliases: [], deletedIds: [] },
        });
    });

    test("@core keeps the head placement when both sides move the same paragraph", () => {
        const base = "A ^a\n\nB ^b\n\nC ^c\n\nD ^d\n";
        const head = "A ^a\n\nC ^c\n\nB ^b\n\nD ^d\n";
        const mine = "A ^a\n\nC ^c\n\nD ^d\n\nB ^b\n";
        expect(merge3(base, mine, head)).toMatchObject({
            ok: true, text: head, conflicts: [], ids: { aliases: [], deletedIds: [] },
        });
    });

    test("@core keeps head precedence across divergent single-paragraph moves", () => {
        const ids = ["a", "b", "c", "d", "e"];
        const render = (order: string[]) => order.map((id) => `${id.toUpperCase()} ^${id}\n`).join("\n");
        const move = (id: string, position: number) => {
            const order = ids.filter((value) => value !== id);
            order.splice(position, 0, id);
            return order;
        };
        for (const [original, id] of ids.entries()) {
            for (let headPosition = 0; headPosition < ids.length; headPosition++) {
                for (let minePosition = 0; minePosition < ids.length; minePosition++) {
                    if (headPosition === original || minePosition === original || headPosition === minePosition) continue;
                    const head = render(move(id, headPosition));
                    const mine = render(move(id, minePosition));
                    expect(merge3(render(ids), mine, head)).toMatchObject({
                        ok: true, text: head, conflicts: [], ids: { aliases: [], deletedIds: [] },
                    });
                }
            }
        }
    });

    test("@core reports text differences at the head placement after divergent moves", () => {
        const base = "A ^a\n\nB ^b\n\nC ^c\n\nD ^d\n";
        const head = "A ^a\n\nC ^c\n\nB ^b\n\nD ^d\n";
        const mine = "A ^a\n\nC ^c\n\nD ^d\n\nB from mine ^b\n";
        expect(merge3(base, mine, head)).toMatchObject({
            ok: true, text: head, ids: { aliases: [], deletedIds: [] },
            conflicts: [{ kept: "B ^b", base: "B ^b", mine: "B from mine ^b", suggested: null }],
        });
    });

    test("@core locates a divergent move after an earlier merged insert", () => {
        const base = "A ^a\n\nB ^b\n\nC ^c\n\nD ^d\n";
        const head = "A ^a\n\nC ^c\n\nB head ^b\n\nD ^d\n";
        const mine = "Intro\n\nA ^a\n\nC ^c\n\nD ^d\n\nB mine ^b\n";
        expect(merge3(base, mine, head)).toMatchObject({
            ok: true, text: `Intro\n\n${head}`,
            conflicts: [{ at: 6, id: "b", kept: "B head ^b", base: "B ^b", mine: "B mine ^b" }],
        });
    });

    test("@core keeps equal moved edits without changing final line endings", () => {
        for (const newline of ["\n", "\r\n"]) {
            const render = (items: string[]) => items.join(newline + newline);
            const base = render(["A ^a", "B ^b", "C ^c", "D ^d"]);
            const head = render(["A ^a", "C ^c", "B new ^b", "D ^d"]);
            const mine = render(["A ^a", "C ^c", "D ^d", "B new ^b"]);
            expect(merge3(base, mine, head)).toMatchObject({ ok: true, text: head, conflicts: [] });
        }
        const mixedBase = "A ^a\r\n\r\nB ^b\n\nC ^c\n\nD ^d\n";
        const mixedHead = "A ^a\r\n\r\nC ^c\n\nB ^b\n\nD ^d\n";
        const mixedMine = "A ^a\r\n\r\nC ^c\n\nD ^d\n\nB ^b\n";
        expect(merge3(mixedBase, mixedMine, mixedHead)).toMatchObject({
            ok: true, text: mixedHead, conflicts: [],
        });
    });

    test("@core keeps head placement for multiline and standalone blocks", () => {
        const multiline = "B first\nB second ^b\n";
        const base = `A ^a\n\n${multiline}\nC ^c\n\nD ^d\n`;
        const head = `A ^a\n\nC ^c\n\n${multiline}\nD ^d\n`;
        const mine = "A ^a\n\nC ^c\n\nD ^d\n\nB first\nB edited ^b\n";
        expect(merge3(base, mine, head)).toMatchObject({
            ok: true, text: head,
            conflicts: [{
                kept: "B first\nB second ^b", base: "B first\nB second ^b",
                mine: "B first\nB edited ^b", suggested: null,
            }],
        });
        const standalone = "> B\n\n^b\n";
        const blockBase = `A ^a\n\n${standalone}\nC ^c\n\nD ^d\n`;
        const blockHead = `A ^a\n\nC ^c\n\n${standalone}\nD ^d\n`;
        const blockMine = `A ^a\n\nC ^c\n\nD ^d\n\n${standalone}`;
        expect(merge3(blockBase, blockMine, blockHead)).toMatchObject({
            ok: true, text: blockHead, conflicts: [], ids: { aliases: [], deletedIds: [] },
        });
        expect(merge3(blockBase.trimEnd(), blockMine.trimEnd(), blockHead.trimEnd())).toMatchObject({
            ok: true, text: blockHead.trimEnd(), conflicts: [], ids: { aliases: [], deletedIds: [] },
        });
    });

    test("@core preserves unrelated insertions while resolving a moved paragraph", () => {
        const base = "A ^a\n\nB ^b\n\nC ^c\n\nD ^d\n";
        const head = "A ^a\n\nC ^c\n\nB head ^b\n\nD ^d\n";
        const mine = "A ^a\n\nC ^c\n\nD ^d\n\nExtra\n\nB mine ^b\n";
        expect(merge3(base, mine, head)).toMatchObject({
            ok: true, text: `${head}\nExtra\n`,
            conflicts: [{ kept: "B head ^b", base: "B ^b", mine: "B mine ^b", suggested: null }],
        });
    });

    test("@core accepts a swap made by only one side", () => {
        const base = "A ^a\n\nB ^b\n";
        const mine = "B ^b\n\nA ^a\n";
        expect(merge3(base, mine, base)).toMatchObject({
            ok: true, text: mine, conflicts: [], ids: { aliases: [], deletedIds: [] },
        });
    });

    test("@core restores split IDs and aliases joined IDs through the merge", () => {
        const splitBase = "alpha beta ^id\nAfter\n";
        expect(merge3(splitBase, "alpha\nbeta ^id\nAfter\n", splitBase)).toMatchObject({
            ok: true, text: "alpha\nbeta ^id\nAfter\n", conflicts: [],
            ids: { aliases: [], deletedIds: [] },
        });
        const joinBase = "One ^a\nTwo ^b\n";
        expect(merge3(joinBase, "One ^a Two ^b\n", joinBase)).toMatchObject({
            ok: true, text: "One Two ^b\n", conflicts: [],
            ids: { aliases: [{ id: "a", target: "b" }], deletedIds: [] },
        });
    });

    test("@core keeps a one-sided block edit without its removed standalone ID", () => {
        for (const ending of ["\n", "\r\n"]) {
            const base = ["> quote", "", "^id", "", "After", ""].join(ending);
            const mine = ["> quote edit", "", "After", ""].join(ending);
            const head = base.replace("After", "Head");
            const expected = ["> quote edit", "", "Head", ""].join(ending);
            expect(merge3(base, mine, head)).toMatchObject({
                ok: true, text: expected, conflicts: [], ids: { aliases: [], deletedIds: ["id"] },
            });
        }
        const base = "> quote\n\n^id";
        expect(merge3(base, "> quote", base)).toMatchObject({
            ok: true, text: "> quote", conflicts: [], ids: { aliases: [], deletedIds: ["id"] },
        });
    });

    test("@core tracks standalone IDs on repeated blocks without guessing", () => {
        const base = "> same\n\n^a\n\n> same\n\n^b\n\nEnd\n";
        for (const [removed, kept] of [["a", "b"], ["b", "a"]]) {
            const mine = `> same\n\n^${kept}\n\nEnd\n`;
            expect(merge3(base, mine, base)).toMatchObject({
                ok: true, text: mine, conflicts: [], ids: { aliases: [], deletedIds: [removed] },
            });
        }
        expect(merge3(base, "> same\n\nEnd\n", base)).toMatchObject({
            ok: true, text: "> same\n\nEnd\n", conflicts: [], ids: { deletedIds: ["a", "b"] },
        });
    });

    test("@core does not move a deleted block ID onto another edited block", () => {
        const base = "> quote\n\n^id\n\nAfter\n";
        expect(merge3(base, "After changed\n", base)).toMatchObject({
            ok: true, text: "After changed\n", conflicts: [], ids: { deletedIds: ["id"] },
        });
        expect(merge3(base, "After\n", base)).toMatchObject({
            ok: true, text: "After\n", ids: { aliases: [], deletedIds: ["id"] },
        });
    });

    test("@core retains paragraph IDs in conflict choices", () => {
        expect(merge3("A ^x\n", "A mine ^x\n", "A head ^x\n")).toMatchObject({
            ok: true, text: "A head ^x\n",
            conflicts: [{ kept: "A head ^x", base: "A ^x", mine: "A mine ^x", suggested: null }],
        });
        expect(merge3("Gone ^old\nNext\n", "Gone edit ^old\nNext\n", "Next\n")).toMatchObject({
            ok: true, text: "Next\n",
            conflicts: [{ kept: "", base: "Gone ^old", mine: "Gone edit ^old", suggested: null }],
            ids: { deletedIds: [] },
        });
    });

    test("@core applies untouched adjacent edits alongside a conflict", () => {
        const base = "a\nb\nc\nd\n";
        const head = "A\nB\nc\nd\n";
        const mine = "a\nother\nC\nd\n";
        const merged = merge3(base, mine, head);
        expect(merged.ok).toBe(true);
        if (!merged.ok) throw new Error("Unexpected invalid merge");
        expect(merged.text).toBe("A\nB\nC\nd\n");
        expect(merged.conflicts).toEqual([{ at: 1, id: null, kept: "B", base: "b", mine: "other", suggested: null }]);
    });
});
