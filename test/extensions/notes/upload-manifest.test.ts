import { expect, test } from "bun:test";
import { MAX_NOTE_BYTES, noteBytes } from "../../../extensions/notes/limits.ts";
import { NotesRefusal } from "../../../extensions/notes/store/refusal.ts";

test("note size counts UTF-8 bytes at the limit", () => {
    expect(noteBytes("")).toBe(0);
    expect(noteBytes("crow 😀")).toBe(9);
    expect(noteBytes("é".repeat(MAX_NOTE_BYTES / 2))).toBe(MAX_NOTE_BYTES);
    expect(noteBytes("x".repeat(MAX_NOTE_BYTES - 4) + "😀")).toBe(MAX_NOTE_BYTES);
});

test("note size rejects text over the byte limit", () => {
    for (const text of ["x".repeat(MAX_NOTE_BYTES + 1), "é".repeat(MAX_NOTE_BYTES / 2) + "x"]) {
        try {
            noteBytes(text);
            throw new Error("expected note size refusal");
        } catch (error) {
            expect(error).toBeInstanceOf(NotesRefusal);
            expect(error).toMatchObject({ status: 413, message: `note text exceeds the 1 MiB limit (${MAX_NOTE_BYTES} bytes)` });
        }
    }
});
