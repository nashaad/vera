import { describe, expect, test } from "bun:test";
import { parsePatchFiles } from "@pierre/diffs";

import { capDiff } from "../../clients/ui/src/session/diff/cap.ts";
import { diffPaneSnapshot } from "../../clients/ui/src/session/diff/pane-snapshot.ts";

function parsed(body: string) {
    const patch = `diff --git a/crow.txt b/crow.txt\n--- a/crow.txt\n+++ b/crow.txt\n${body}`;
    return parsePatchFiles(patch)[0]!.files[0]!;
}

function file(diff: ReturnType<typeof parsed>, collapsed = false) {
    return { path: "crow.txt", status: "modified", collapsed, diffs: [{ diff, cut: false }] };
}

describe("diff pane snapshot", () => {
    test("serializes hunk specs and indexed mixed lines", () => {
        const diff = parsed("@@ -1,3 +1,3 @@ nest\n before\n-old\n+new\n after\n@@ -10,1 +10,1 @@\n-away\n+home\n");
        const result = diffPaneSnapshot("Review", [file(diff)])!;
        expect(result.text).toContain("@@ -1,3 +1,3 @@ nest\n before\n-old\n+new\n after\n");
        expect(result.text).toContain("@@ -10,1 +10,1 @@\n-away\n+home\n");
        expect(result.text).toContain("expanded context excluded");
    });

    test("uses capped content and excludes collapsed and unselected files", () => {
        const diff = parsed(`@@ -0,0 +1,3 @@\n+one\n+two\n+secret\n`);
        const capped = capDiff(diff, 2);
        const result = diffPaneSnapshot("Changes", [{ ...file(capped.diff), diffs: [capped] }, { ...file(diff, true), path: "hidden.txt" }])!;
        expect(result.text).toContain("+one\n+two\n");
        expect(result.text).not.toContain("secret");
        expect(result.text).toContain("hidden.txt (modified)\nCollapsed");
        expect(diffPaneSnapshot("Review", [])).toBeUndefined();
    });

    test("reports unavailable files without hidden content", () => {
        const result = diffPaneSnapshot("Changes", [{ path: "crow.txt", collapsed: false, diffs: [], unavailable: "Diff not loaded: failed" }])!;
        expect(result.text).toContain("Diff not loaded: failed");
    });

    test("fails on UTF-8 byte overflow rather than truncating", () => {
        const diff = parsed(`@@ -0,0 +1,1 @@\n+${"鸦".repeat(22000)}\n`);
        expect(() => diffPaneSnapshot("Review", [file(diff)])).toThrow("too large");
    });
});
