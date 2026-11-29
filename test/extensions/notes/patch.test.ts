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
        ], 7)).toEqual({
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
        ], 8)).toEqual({ ok: true, text: head.replace("Support load is unknown.", "Support load is known.") });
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

    test("@core preserves bytes and applies operations in order", () => {
        const source = "船\talpha\r\nnext\r\nlast";
        expect(applyAnchoredPatch(source, source, [
            { op: "replace", anchor: "alpha", text: "beta" },
            { op: "insert_after", anchor: "beta", text: "!" },
        ], 4)).toEqual({ ok: true, text: "船\tbeta!\r\nnext\r\nlast" });
    });
});
