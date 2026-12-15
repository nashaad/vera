import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseNoteWidthPreference, readNoteWidthPreference, writeNoteWidthPreference } from "../../../extensions/notes/note-width-preference.ts";

const directories: string[] = [];
function profile(): string {
    const path = mkdtempSync(join(tmpdir(), "notes-note-width-"));
    directories.push(path);
    return path;
}
afterEach(() => {
    for (const directory of directories.splice(0)) rmSync(directory, { recursive: true, force: true });
});

describe("note width preference", () => {
    test("defaults to the narrow column and persists Full width", () => {
        const path = profile();
        expect(readNoteWidthPreference(path)).toEqual({ fullWidth: false });
        writeNoteWidthPreference(path, { fullWidth: true });
        expect(readNoteWidthPreference(path)).toEqual({ fullWidth: true });
        writeNoteWidthPreference(path, { fullWidth: false });
        expect(readNoteWidthPreference(path)).toEqual({ fullWidth: false });
    });

    test("rejects anything but the one boolean field", () => {
        expect(() => parseNoteWidthPreference({ fullWidth: "yes" })).toThrow();
        expect(() => parseNoteWidthPreference({ fullWidth: true, extra: 1 })).toThrow();
        expect(() => parseNoteWidthPreference(null)).toThrow();
        expect(() => parseNoteWidthPreference([true])).toThrow();
    });

    test("an invalid stored file is an error, not a silent default", () => {
        const path = profile();
        writeFileSync(join(path, "note-width-preference.json"), '{"fullWidth":"yes"}');
        expect(() => readNoteWidthPreference(path)).toThrow();
        expect(readFileSync(join(path, "note-width-preference.json"), "utf8")).toBe('{"fullWidth":"yes"}');
    });
});
