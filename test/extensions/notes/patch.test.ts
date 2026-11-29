import { describe, expect, test } from "bun:test";
import { applyAnchoredPatch } from "../../../extensions/notes/core/patch.ts";

describe("anchored note patches", () => {
    const base = "# Launch\n\nThe launch is Friday.\n\n- Book the venue\n- Send invites\n- Order swag\n\nSupport load is unknown.\n";

    test("@core replaces, inserts and deletes exact anchors", () => {
        expect(applyAnchoredPatch(base, base, [
            { op: "replace", anchor: "The launch is Friday.", text: "The launch is Monday." },
            { op: "insert_after", anchor: "- Order swag", text: "\n- Print badges" },
            { op: "insert_before", anchor: "- Send invites", text: "- Find the map\n" },
            { op: "replace", anchor: "\n\nSupport load is unknown.", text: "" },
        ], 7)).toMatchObject({
            ok: true,
            text: "# Launch\n\nThe launch is Monday.\n\n- Book the venue\n- Find the map\n- Send invites\n- Order swag\n- Print badges\n",
        });
    });

    test("@core reports missing and ambiguous anchors without partial output", () => {
        expect(applyAnchoredPatch(base, base, [
            { op: "replace", anchor: "The launch is Friday.", text: "Monday" },
            { op: "replace", anchor: "missing", text: "x" },
        ], 7)).toEqual({ ok: false, error: "anchor_not_found", head_rev: 7 });
        expect(applyAnchoredPatch(base, base, [{ op: "replace", anchor: "- ", text: "" }], 8))
            .toEqual({ ok: false, error: "anchor_ambiguous", matches: 3 });
        expect(applyAnchoredPatch("aaa", "aaa", [{ op: "replace", anchor: "aa", text: "" }], 8))
            .toEqual({ ok: false, error: "anchor_ambiguous", matches: 2 });
    });

    test("@core reapplies a stale patch when its paragraph is unchanged", () => {
        const head = base.replace("The launch is Friday.", "The launch is Monday.");
        expect(applyAnchoredPatch(base, head, [
            { op: "replace", anchor: "Support load is unknown.", text: "Support load is known." },
        ], 8)).toMatchObject({ ok: true, text: head.replace("Support load is unknown.", "Support load is known.") });
    });

    test("@core refuses a stale patch if the containing paragraph changed", () => {
        const head = base.replace("The launch is Friday.", "The launch is Friday, pending legal.");
        expect(applyAnchoredPatch(base, head, [
            { op: "replace", anchor: "The launch", text: "Our launch" },
        ], 8)).toEqual({
            ok: false, error: "paragraph_changed", head_rev: 8,
            paragraphs: [{ base_text: "The launch is Friday.", head_text: "The launch is Friday, pending legal." }],
        });
    });

    test("@core restores IDs, reports broken links and ignores ID-only stale edits", () => {
        expect(applyAnchoredPatch("Launch\n", "Launch ^id\n", [
            { op: "replace", anchor: "Launch", text: "Launch tomorrow" },
        ], 8)).toMatchObject({ ok: true, text: "Launch tomorrow ^id\n", kept_ids: [] });
        expect(applyAnchoredPatch("Launch ^id\n", "Launch ^id\n", [
            { op: "replace", anchor: "Launch ^id", text: "Launch tomorrow" },
        ], 8)).toMatchObject({ ok: true, text: "Launch tomorrow ^id\n", kept_ids: ["id"] });
        expect(applyAnchoredPatch("Launch ^id\nNext\n", "Launch ^id\nNext\n", [
            { op: "replace", anchor: "Launch ^id\n", text: "" },
        ], 8, ["id"])).toMatchObject({ ok: true, text: "Next\n", broken_links: ["id"], deleted_ids: ["id"] });
    });

    test("@core preserves a standalone ID at the end of a note", () => {
        const source = ">quote\n\n^id";
        expect(applyAnchoredPatch(source, source, [
            { op: "replace", anchor: "quote", text: "changed" },
        ], 1)).toMatchObject({ ok: true, text: ">changed\n\n^id", aliases: [], deleted_ids: [] });
    });

    test("@core tracks IDs when deleting either identical paragraph", () => {
        const source = "same ^first\nsame ^second\nother\n";
        for (const [deleted, surviving] of [["first", "second"], ["second", "first"]]) {
            expect(applyAnchoredPatch(source, source, [
                { op: "replace", anchor: `same ^${deleted}\n`, text: "" },
            ], 1, ["first", "second"])).toMatchObject({
                ok: true, text: `same ^${surviving}\nother\n`,
                aliases: [], deleted_ids: [deleted], broken_links: [deleted],
            });
        }
    });

    test("@core keeps the ID of an identical paragraph moved by a patch", () => {
        const source = "same ^first\nsame ^second\nother\n";
        for (const [moved, remaining] of [["first", "second"], ["second", "first"]]) {
            expect(applyAnchoredPatch(source, source, [
                { op: "replace", anchor: `same ^${moved}\n`, text: "" },
                { op: "insert_after", anchor: "other\n", text: `same ^${moved}\n` },
            ], 1, ["first", "second"])).toMatchObject({
                ok: true, text: `same ^${remaining}\nother\nsame ^${moved}\n`,
                aliases: [], deleted_ids: [], broken_links: [],
            });
        }
    });

    test("@core tracks every deletion and move in a run of identical paragraphs", () => {
        const ids = ["a", "b", "c", "d", "e"];
        const paragraph = (id: string) => `same ^${id}\n`;
        const source = ids.map(paragraph).join("") + "tail\n";
        for (const id of ids) {
            const remaining = ids.filter((value) => value !== id).map(paragraph).join("");
            const deletion = { op: "replace" as const, anchor: paragraph(id), text: "" };
            expect(applyAnchoredPatch(source, source, [deletion], 1, ids)).toMatchObject({
                ok: true, text: remaining + "tail\n", aliases: [], deleted_ids: [id], broken_links: [id],
            });
            expect(applyAnchoredPatch(source, source, [
                deletion, { op: "insert_after", anchor: "tail\n", text: paragraph(id) },
            ], 1, ids)).toMatchObject({
                ok: true, text: remaining + "tail\n" + paragraph(id),
                aliases: [], deleted_ids: [], broken_links: [],
            });
        }
    });

    test("@core keeps both IDs when a replacement swaps identical paragraphs", () => {
        const source = "same ^a\nsame ^b\nother\n";
        expect(applyAnchoredPatch(source, source, [
            { op: "replace", anchor: "same ^a\nsame ^b", text: "same ^b\nsame ^a" },
        ], 1, ["a", "b"])).toMatchObject({
            ok: true, text: "same ^b\nsame ^a\nother\n",
            aliases: [], deleted_ids: [], broken_links: [],
        });
    });

    test("@core refuses a patch that fails the structural re-parse", () => {
        expect(applyAnchoredPatch("# Launch ^id\n", "# Launch ^id\n", [
            { op: "replace", anchor: "# Launch ^id", text: "# Tomorrow" },
        ], 8)).toEqual({
            ok: false, error: "invalid_merge",
            failures: [{ kind: "structural_line", line: 1, text: "# Tomorrow ^id" }],
        });
    });

    test("@core escapes inserted stray carets without touching links or code", () => {
        expect(applyAnchoredPatch("Score: ", "Score: ", [
            { op: "insert_after", anchor: "Score: ", text: "^42 [[Doc#^id]]" },
        ], 1)).toMatchObject({ ok: true, text: "Score: \\^42 [[Doc#^id]]", escaped: 1 });
        const code = "```\nvalue \n```\n";
        expect(applyAnchoredPatch(code, code, [
            { op: "insert_after", anchor: "value ", text: "^42" },
        ], 1)).toMatchObject({ ok: true, text: "```\nvalue ^42\n```\n", escaped: 0 });
    });

    test("@core preserves bytes and applies operations in order", () => {
        const source = "船\talpha\r\nnext\r\nlast";
        expect(applyAnchoredPatch(source, source, [
            { op: "replace", anchor: "alpha", text: "beta" },
            { op: "insert_after", anchor: "beta", text: "!" },
        ], 4)).toMatchObject({ ok: true, text: "船\tbeta!\r\nnext\r\nlast" });
    });
});
