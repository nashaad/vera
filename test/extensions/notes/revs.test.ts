import { describe, expect, test } from "bun:test";
import { createReversePatch, rebuildRevision } from "../../../extensions/notes/core/revs";

describe("note revisions", () => {
    test("@core rebuilds from the head or a later snapshot", () => {
        const texts = ["first\n", "second\n", "third\n", "fourth\n"] as const;
        const reverse = (rev: number) => ({ rev, reversePatch: createReversePatch(texts[rev - 2]!, texts[rev - 1]!) });
        expect(rebuildRevision({ rev: 4, text: texts[3] }, 2, [reverse(4), reverse(3)])).toBe(texts[1]);
        expect(rebuildRevision({ rev: 3, text: texts[2] }, 1, [reverse(3), reverse(2)])).toBe(texts[0]);
        expect(rebuildRevision({ rev: 4, text: texts[3] }, 4, [])).toBe(texts[3]);
    });

    test("@core preserves mixed line endings, Unicode, tabs and final newline state", () => {
        const texts = ["船\tfirst\r\nsecond\nlast", "船\tfirst\r\nchanged\nlast\n", "船\tfirst\r\nchanged\n最後\r\n"] as const;
        for (let i = 1; i < texts.length; i++) {
            const patch = createReversePatch(texts[i - 1]!, texts[i]!);
            expect(rebuildRevision({ rev: i + 1, text: texts[i]! }, i, [{ rev: i + 1, reversePatch: patch }])).toBe(texts[i - 1]!);
        }
        const unchanged = createReversePatch(texts[0], texts[0]);
        expect(rebuildRevision({ rev: 2, text: texts[0] }, 1, [{ rev: 2, reversePatch: unchanged }])).toBe(texts[0]);
    });

    test("@core rejects missing, out of order, extra and invalid revisions", () => {
        const patch = createReversePatch("a\n", "b\n");
        const source = { rev: 3, text: "b\n" };
        expect(() => rebuildRevision(source, 1, [])).toThrow();
        expect(() => rebuildRevision(source, 1, [{ rev: 2, reversePatch: patch }])).toThrow();
        expect(() => rebuildRevision(source, 3, [{ rev: 3, reversePatch: patch }])).toThrow();
        expect(() => rebuildRevision(source, 0, [])).toThrow();
        expect(() => rebuildRevision(source, 4, [])).toThrow();
    });

    test("@core rejects corrupt patches and mismatched hunks", () => {
        const patch = createReversePatch("a\n", "b\n");
        for (const bad of ["garbage", patch.slice(0, -3), `${patch}garbage\n`]) {
            expect(() => rebuildRevision({ rev: 2, text: "b\n" }, 1, [{ rev: 2, reversePatch: bad }])).toThrow();
        }
        expect(() => rebuildRevision({ rev: 2, text: "c\n" }, 1, [{ rev: 2, reversePatch: patch }])).toThrow();
    });

    test("@core accepts unrelated changes outside compact hunk context", () => {
        const lines = Array.from({ length: 20 }, (_, i) => `line ${i}\n`);
        const previous = lines.join("");
        lines[10] = "changed\n";
        const current = lines.join("");
        lines[0] = "unrelated\n";
        const expected = ["unrelated\n", ...previous.split("\n").slice(1, -1).map(line => `${line}\n`)].join("");
        expect(rebuildRevision({ rev: 2, text: lines.join("") }, 1, [{ rev: 2, reversePatch: createReversePatch(previous, current) }])).toBe(expected);
    });

    test("streams revisions without collecting history", () => {
        let yielded = 0;
        function* revisions() {
            yielded++;
            yield { rev: 2, reversePatch: createReversePatch("one", "two") };
        }
        expect(rebuildRevision({ rev: 2, text: "two" }, 1, revisions())).toBe("one");
        expect(yielded).toBe(1);
    });
});
