import { describe, expect, test } from "bun:test";
import { SaveLoop, type SaveBuffer } from "../../../extensions/notes/browser/save-loop.ts";
import { UPLOAD_OPEN_CONFLICTS_ERROR } from "../../../extensions/notes/upload-errors.ts";
import type { NoteTextChange, SaveNoteResult } from "../../../extensions/notes/types.ts";

class Buffer implements SaveBuffer {
    constructor(public text: string) {}
    getText(): string { return this.text; }
    beginSave(): void {}
    endSave(): void {}
    applyPatch(patch: readonly NoteTextChange[]): void {
        for (const change of [...patch].reverse()) this.text = this.text.slice(0, change.from) + change.insert + this.text.slice(change.to);
    }
}

function success(rev: number, patch: readonly NoteTextChange[] | null = null): SaveNoteResult {
    return {
        rev, merged: patch !== null, patch, conflicts: [],
        ids: { aliases: [], deletedIds: [], strippedIds: [], duplicates: [] },
        broken_links: [], broken_links_total: 0,
    };
}

describe("Notes upload save", () => {
    test("flushes the editor, uploads against its held revision and applies the returned patch", async () => {
        const buffer = new Buffer("old");
        const saves: Array<{ rev: number; text: string }> = [];
        const loop = new SaveLoop({
            rev: 1,
            text: "old",
            buffer,
            save: async (rev, text) => { saves.push({ rev, text }); return success(rev + 1); },
            onStatus: () => {},
            onConflicts: () => {},
        });
        buffer.text = "draft";
        const uploaded: Array<{ rev: number; text: string }> = [];
        expect(await loop.upload("file", async (rev, text) => {
            uploaded.push({ rev, text });
            return success(3, [{ from: 0, to: 4, insert: "merged" }]);
        })).toBe(true);
        expect(saves).toEqual([{ rev: 1, text: "draft" }]);
        expect(uploaded).toEqual([{ rev: 2, text: "file" }]);
        expect(buffer.text).toBe("merged");
        buffer.text = "merged and edited";
        expect(await loop.saveNow()).toBe(true);
        expect(saves.at(-1)).toEqual({ rev: 3, text: "merged and edited" });
    });

    test("applies a source-relative patch before replacing the open note", async () => {
        const buffer = new Buffer("Old note with different length");
        const loop = new SaveLoop({
            rev: 1, text: buffer.text, buffer,
            save: async rev => success(rev + 1),
            onStatus: () => {}, onConflicts: () => {},
        });
        const source = "---\nmetadata\n---\nCrow sails";
        expect(await loop.upload(source, async () => success(2, [{ from: 0, to: 17, insert: "" }]))).toBe(true);
        expect(buffer.text).toBe("Crow sails");
        expect(loop.snapshot()).toEqual({ rev: 2, text: "Crow sails" });
    });

    test("blocks live updates during upload and applies the result through the save callback", async () => {
        const buffer = new Buffer("old");
        const applied: Array<{ sent: string; saved: string; patch: readonly NoteTextChange[] | null; conflicts: number; rejected: readonly number[] }> = [];
        const saved: Array<{ base: number; rev: number }> = [];
        let release: ((result: SaveNoteResult) => void) | undefined;
        const loop = new SaveLoop({
            rev: 1,
            text: "old",
            buffer,
            save: async rev => success(rev + 1),
            applySaveResult: (sent, text, patch, conflicts, rejected) => {
                applied.push({ sent, saved: text, patch, conflicts: conflicts.length, rejected });
                if (patch !== null) buffer.applyPatch(patch);
            },
            onSaved: (base, rev) => saved.push({ base, rev }),
            onStatus: () => {},
            onConflicts: () => {},
        });
        const pending = loop.upload("file", () => new Promise(resolve => { release = resolve; }));
        for (let i = 0; i < 5; i++) await Promise.resolve();
        expect(loop.isSaving()).toBe(true);
        expect(loop.receive(1, 2, "remote", () => { buffer.text = "remote"; })).toBe(false);
        release!(success(2, [{ from: 0, to: 4, insert: "merged" }]));
        expect(await pending).toBe(true);
        expect(buffer.text).toBe("merged");
        expect(applied).toEqual([{ sent: "old", saved: "merged", patch: [{ from: 0, to: 3, insert: "merged" }], conflicts: 0, rejected: [] }]);
        expect(saved).toEqual([{ base: 1, rev: 2 }]);
        expect(loop.snapshot()).toEqual({ rev: 2, text: "merged" });
    });

    test("stopping during upload does not apply the result to the closed editor", async () => {
        const buffer = new Buffer("old");
        let release: ((result: SaveNoteResult) => void) | undefined;
        const loop = new SaveLoop({
            rev: 1, text: "old", buffer,
            save: async rev => success(rev + 1),
            onStatus: () => {}, onConflicts: () => {},
        });
        const pending = loop.upload("file", () => new Promise(resolve => { release = resolve; }));
        for (let i = 0; i < 5; i++) await Promise.resolve();
        loop.stop();
        release!(success(2));
        expect(await pending).toBe(false);
        expect(buffer.text).toBe("old");
    });

    test("uploads unchanged text for image changes and preserves text on failure", async () => {
        const buffer = new Buffer("same");
        const statuses: Array<{ status: string; message?: string }> = [];
        const loop = new SaveLoop({
            rev: 7,
            text: "same",
            buffer,
            save: async rev => success(rev + 1),
            onStatus: (status, message) => statuses.push({ status, message }),
            onConflicts: () => {},
        });
        let called = false;
        expect(await loop.upload("same", async rev => { called = true; return success(rev + 1); })).toBe(true);
        expect(called).toBe(true);
        expect(await loop.upload("replacement", async rev => {
            expect(rev).toBe(8);
            throw new Error(UPLOAD_OPEN_CONFLICTS_ERROR);
        })).toBe(false);
        expect(buffer.text).toBe("same");
        expect(statuses.at(-1)).toEqual({ status: "error", message: "Resolve open conflicts before uploading into this note." });
    });
});
