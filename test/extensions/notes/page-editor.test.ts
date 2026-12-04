import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { undo } from "@codemirror/commands";
import { EditorBuffer } from "../../../extensions/notes/browser/editor-buffer.ts";
import { SaveLoop } from "../../../extensions/notes/browser/save-loop.ts";
import type { NoteConflict, NoteTextChange, SaveNoteResult } from "../../../extensions/notes/types.ts";
import { installDOM } from "../../../packages/notes/test/dom.ts";

interface PendingSave {
    readonly rev: number;
    readonly text: string;
    readonly resolve: (result: SaveNoteResult) => void;
}

function success(rev: number, patch: readonly NoteTextChange[] | null = null, conflicts: readonly NoteConflict[] = []): SaveNoteResult {
    return {
        rev, merged: patch !== null, patch, conflicts, broken_links: [], broken_links_total: 0,
        ids: { aliases: [], deletedIds: [], strippedIds: [], duplicates: [] },
    };
}

async function settle(): Promise<void> {
    await Promise.resolve();
    await Promise.resolve();
}

describe("Notes page editor saves", () => {
    let restoreDOM: () => void;
    let buffer: EditorBuffer | undefined;

    beforeEach(() => {
        restoreDOM = installDOM();
    });

    afterEach(() => {
        buffer?.destroy();
        buffer = undefined;
        restoreDOM();
    });

    test("@core maps a returned patch over edits typed during the save, retaining undo", async () => {
        const parent = document.createElement("div");
        document.body.append(parent);
        let changed = (): void => {};
        buffer = new EditorBuffer(parent, "north\r\nsouth\r\n", () => changed());
        const calls: PendingSave[] = [];
        const loop = new SaveLoop({
            rev: 1,
            text: buffer.getText(),
            buffer,
            save: (rev, text) => new Promise(resolve => calls.push({ rev, text, resolve })),
            setTimer: () => 1 as unknown as ReturnType<typeof setTimeout>,
            clearTimer: () => {},
            onStatus: () => {},
            onConflicts: () => {},
        });
        changed = () => loop.changed();
        buffer.view.dispatch({ changes: { from: 0, insert: "The " } });
        const first = loop.saveNow();
        buffer.view.dispatch({ changes: { from: buffer.view.state.doc.line(2).to, insert: "!" } });
        const selection = buffer.view.state.selection.main.head;
        calls[0]!.resolve(success(2, [{ from: 4, to: 9, insert: "NORTH" }]));
        for (let attempt = 0; attempt < 100 && calls.length < 2; attempt++) await settle();
        expect(buffer.getText()).toBe("The NORTH\r\nsouth!\r\n");
        expect(buffer.view.state.selection.main.head).toBe(selection);
        expect(calls).toHaveLength(2);
        expect(calls[1]!.rev).toBe(2);
        expect(calls[1]!.text).toBe("The NORTH\r\nsouth!\r\n");
        calls[1]!.resolve(success(3));
        expect(await first).toBe(true);
        expect(undo(buffer.view)).toBe(true);
        expect(buffer.getText()).toBe("The NORTH\r\nsouth\r\n");
    });
});
