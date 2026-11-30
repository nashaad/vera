import { describe, expect, test } from "bun:test";
import { SaveLoop, type SaveBuffer } from "../../../extensions/notes/browser/save-loop.ts";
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
    return { rev, merged: patch !== null, patch, conflicts: [], ids: { aliases: [], deletedIds: [], strippedIds: [], duplicates: [] } };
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

    test("uploads unchanged text for image changes and preserves text on failure", async () => {
        const buffer = new Buffer("same");
        const statuses: string[] = [];
        const loop = new SaveLoop({
            rev: 7,
            text: "same",
            buffer,
            save: async rev => success(rev + 1),
            onStatus: status => statuses.push(status),
            onConflicts: () => {},
        });
        let called = false;
        expect(await loop.upload("same", async rev => { called = true; return success(rev + 1); })).toBe(true);
        expect(called).toBe(true);
        expect(await loop.upload("replacement", async rev => {
            expect(rev).toBe(8);
            throw new Error("could not upload");
        })).toBe(false);
        expect(buffer.text).toBe("same");
        expect(statuses.at(-1)).toBe("error");
    });
});
