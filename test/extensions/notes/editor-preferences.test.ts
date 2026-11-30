import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, mkdirSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readEditorPreference, writeEditorPreference } from "../../../extensions/notes/editor-preferences.ts";

const directories: string[] = [];
function profile(): string {
    const path = mkdtempSync(join(tmpdir(), "notes-editor-preference-"));
    directories.push(path);
    return path;
}
afterEach(() => {
    for (const directory of directories.splice(0)) rmSync(directory, { recursive: true, force: true });
});

describe("editor preference", () => {
    test("persists choices and resets to built-in", () => {
        const path = profile();
        const choice = { extensionId: "editor.example_1", pageId: "note-editor" };
        expect(readEditorPreference(path)).toBeNull();
        writeEditorPreference(path, choice);
        expect(JSON.parse(readFileSync(join(path, "editor-preference.json"), "utf8"))).toEqual(choice);
        expect(readEditorPreference(path)).toEqual(choice);
        writeEditorPreference(path, null);
        expect(readFileSync(join(path, "editor-preference.json"), "utf8")).toBe("null");
        expect(readEditorPreference(path)).toBeNull();
    });

    test("rejects invalid choices and preserves the prior file", () => {
        const path = profile();
        writeEditorPreference(path, null);
        for (const choice of [
            { extensionId: "../bad", pageId: "editor" },
            { extensionId: "valid", pageId: "Bad" },
            { extensionId: "valid", pageId: "a".repeat(33) },
            { extensionId: "a".repeat(4096), pageId: "editor" },
            { extensionId: "valid", pageId: "editor", extra: true },
        ]) {
            expect(() => writeEditorPreference(path, choice)).toThrow();
            expect(readEditorPreference(path)).toBeNull();
        }
    });

    test("rejects corrupt, malformed, oversized and non-file input", () => {
        const path = profile();
        const file = join(path, "editor-preference.json");
        for (const content of ["{", "[]", "{}", '{"extensionId":"ok","pageId":"bad_id"}', " ".repeat(4097), Buffer.from([0xff])]) {
            writeFileSync(file, content);
            expect(() => readEditorPreference(path)).toThrow();
        }
        rmSync(file);
        mkdirSync(file);
        expect(() => readEditorPreference(path)).toThrow();
    });

    test("does not follow a preference symlink on read or write", () => {
        const path = profile();
        const target = join(path, "target");
        const file = join(path, "editor-preference.json");
        writeFileSync(target, '"secret"');
        symlinkSync(target, file);
        expect(() => readEditorPreference(path)).toThrow();
        writeEditorPreference(path, null);
        expect(readFileSync(target, "utf8")).toBe('"secret"');
        expect(readEditorPreference(path)).toBeNull();
    });

    test("replaces atomically and cleans temporary files on failure", () => {
        const path = profile();
        const file = join(path, "editor-preference.json");
        writeEditorPreference(path, { extensionId: "first", pageId: "edit" });
        const old = readFileSync(file, "utf8");
        const fd = require("node:fs").openSync(file, "r");
        try {
            writeEditorPreference(path, { extensionId: "second", pageId: "edit" });
            expect(readFileSync(fd, "utf8")).toBe(old);
            expect(readEditorPreference(path)).toEqual({ extensionId: "second", pageId: "edit" });
        } finally {
            require("node:fs").closeSync(fd);
        }
        rmSync(file);
        mkdirSync(file);
        expect(() => writeEditorPreference(path, null)).toThrow();
        expect(readdirSync(path)).toEqual(["editor-preference.json"]);
    });
});
