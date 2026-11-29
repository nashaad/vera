import { expect, test } from "bun:test";
import { noteChanges } from "../../../extensions/notes/changes.ts";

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
