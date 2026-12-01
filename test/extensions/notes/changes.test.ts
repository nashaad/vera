import { expect, test } from "bun:test";
import { noteChanges, refineNoteChanges } from "../../../extensions/notes/changes.ts";

test("remote changes use source UTF-16 offsets and preserve line endings", () => {
    const before = "🦜 first\r\nstay\r\nold\r\nend";
    const after = "🦜 FIRST\r\nstay\r\nnew\r\nend!\n";
    expect(noteChanges(before, after)).toEqual([
        { from: 0, to: "🦜 first\r\n".length, insert: "🦜 FIRST\r\n" },
        { from: "🦜 first\r\nstay\r\n".length, to: before.length, insert: "new\r\nend!\n" },
    ]);
});

test("remote changes represent insertions, deletions and unchanged text", () => {
    expect(noteChanges("", "🐦\r\n")).toEqual([{ from: 0, to: 0, insert: "🐦\r\n" }]);
    expect(noteChanges("🐦\r\n", "")).toEqual([{ from: 0, to: 4, insert: "" }]);
    expect(noteChanges("same\r\n", "same\r\n")).toEqual([]);
});

test("refined changes keep shared bytes and source offsets", () => {
    const before = "🐦 local\r\nunchanged\r\nlast line\r\n";
    const after = "🐦 remote local\r\nunchanged\r\nlast\r\n";
    expect(refineNoteChanges(before, noteChanges(before, after))).toEqual([
        { from: "🐦 ".length, to: "🐦 ".length, insert: "remote " },
        { from: "🐦 local\r\nunchanged\r\nlast".length, to: "🐦 local\r\nunchanged\r\nlast line".length, insert: "" },
    ]);
    expect(refineNoteChanges("same", [{ from: 0, to: 4, insert: "same" }])).toEqual([]);
});

for (const { name, before, after, change } of [
    { name: "shared high surrogate", before: "a 🦉 b\n", after: "a 🦜 b\n", change: { from: 2, to: 4, insert: "🦜" } },
    { name: "shared low surrogate", before: "a \uD83D\uDC26 b\n", after: "a \uD83E\uDC26 b\n", change: { from: 2, to: 4, insert: "\uD83E\uDC26" } },
    { name: "LF to CRLF", before: "a\n", after: "a\r\n", change: { from: 1, to: 2, insert: "\r\n" } },
    { name: "CRLF to LF", before: "a\r\n", after: "a\n", change: { from: 1, to: 3, insert: "\n" } },
    { name: "text inside CRLF", before: "a\r\n", after: "a\rX\n", change: { from: 1, to: 3, insert: "\rX\n" } },
]) {
    test(`@core refined changes keep ${name} pairs whole`, () => {
        expect(refineNoteChanges(before, noteChanges(before, after))).toEqual([change]);
    });
}
