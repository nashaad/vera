import { describe, expect, test } from "bun:test";
import { lineDiff, wordDiff } from "../../../extensions/notes/core/diff.ts";
import { merge3 } from "../../../extensions/notes/core/merge3.ts";

describe("note diff and merge", () => {
    test("@core exposes line and word diffs", () => {
        expect(lineDiff("one\ntwo\n", "one\nthree\n").some((part) => part.removed && part.value === "two\n")).toBe(true);
        expect(wordDiff("one two", "one three").some((part) => part.added && part.value === "three")).toBe(true);
    });

    test("@core merges independent and adjacent paragraphs", () => {
        const base = "one\ntwo\nthree\nfour\n";
        const head = "one\nTWO\nthree\nfour\n";
        const mine = "one\ntwo\nTHREE\nfour\n";
        expect(merge3(base, mine, head)).toEqual({ ok: true, text: "one\nTWO\nTHREE\nfour\n", conflicts: [] });
    });

    test("@core keeps the head on overlapping paragraphs", () => {
        const base = "before\nThe launch is Friday.\nafter\n";
        const head = base.replace("Friday", "Monday");
        const mine = base.replace("Friday", "Tuesday");
        expect(merge3(base, mine, head)).toEqual({
            ok: true,
            text: head,
            conflicts: [{ kept: "The launch is Monday.", base: "The launch is Friday.", mine: "The launch is Tuesday.", suggested: null }],
        });
    });

    test("@core suggests only clean word merges", () => {
        const base = "Launch on Friday";
        const head = "Launch on Monday";
        const mine = "Launch on Friday with toast";
        expect(merge3(base, mine, head)).toEqual({
            ok: true,
            text: head,
            conflicts: [{ kept: head, base, mine, suggested: "Launch on Monday with toast" }],
        });
        const punctuationBase = "The launch is Friday.";
        const comma = merge3(punctuationBase, "The launch is Friday, pending legal.", "The launch is Monday.");
        const sentence = merge3(punctuationBase, "The launch is Friday. Pending legal.", "The launch is Monday.");
        expect(comma.ok && comma.conflicts[0]?.suggested).toBeNull();
        expect(sentence.ok && sentence.conflicts[0]?.suggested).toBe("The launch is Monday. Pending legal.");
    });

    test("@core retries an identical save without duplicate inserts or conflicts", () => {
        const base = "# T\n\nalpha\n\nbeta\n";
        const inserted = "# T\n\nalpha\n\nnew line\n\nbeta\n";
        expect(merge3(base, inserted, inserted)).toEqual({ ok: true, text: inserted, conflicts: [] });
        const changed = base.replace("alpha", "alpha fixed");
        expect(merge3(base, changed, changed)).toEqual({ ok: true, text: changed, conflicts: [] });
    });

    test("@core takes shared hunks once while merging other edits", () => {
        const base = "alpha\nbeta\ngamma\ndelta\n";
        const head = "alpha fixed\nnew line\nbeta\ngamma\ndelta\nhead\n";
        const mine = "alpha fixed\nnew line\nbeta\nmine\ngamma\ndelta\n";
        expect(merge3(base, mine, head)).toEqual({
            ok: true, text: "alpha fixed\nnew line\nbeta\nmine\ngamma\ndelta\nhead\n", conflicts: [],
        });
    });

    test("@core keeps both same-point inserts in head-first order", () => {
        expect(merge3("one\ntwo\n", "one\nMINE\ntwo\n", "one\nHEAD\ntwo\n"))
            .toEqual({ ok: true, text: "one\nHEAD\nMINE\ntwo\n", conflicts: [] });
    });

    test("@core handles edit against delete in either direction", () => {
        expect(merge3("one\ntwo\n", "one\nTWO\n", "one\n")).toEqual({
            ok: true, text: "one\n", conflicts: [{ kept: "", base: "two", mine: "TWO", suggested: null }],
        });
        expect(merge3("one\ntwo\n", "one\n", "one\nTWO\n")).toEqual({
            ok: true, text: "one\nTWO\n", conflicts: [{ kept: "TWO", base: "two", mine: "", suggested: null }],
        });
    });

    test("@core preserves original bytes on no-op and unrelated merges", () => {
        for (const ending of ["", "\n", "\r\n"]) {
            const base = `船\talpha\r\nblank\r\nlast${ending}`;
            expect(merge3(base, base, base)).toEqual({ ok: true, text: base, conflicts: [] });
            const mine = base.replace("alpha", "omega");
            const head = base.replace("last", "最後");
            expect(merge3(base, mine, head)).toEqual({ ok: true, text: mine.replace("last", "最後"), conflicts: [] });
        }
    });

    test("@core applies untouched adjacent edits alongside a conflict", () => {
        const base = "a\nb\nc\nd\n";
        const head = "A\nB\nc\nd\n";
        const mine = "a\nother\nC\nd\n";
        const merged = merge3(base, mine, head);
        expect(merged.ok).toBe(true);
        if (!merged.ok) throw new Error("Unexpected invalid merge");
        expect(merged.text).toBe("A\nB\nC\nd\n");
        expect(merged.conflicts).toEqual([{ kept: "B", base: "b", mine: "other", suggested: null }]);
    });
});
