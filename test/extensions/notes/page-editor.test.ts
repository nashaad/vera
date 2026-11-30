import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { undo } from "@codemirror/commands";
import { EditorView } from "@codemirror/view";
import type { NotesApi } from "../../../extensions/notes/browser/api.ts";
import { EditorBuffer } from "../../../extensions/notes/browser/editor-buffer.ts";
import { NoteView } from "../../../extensions/notes/browser/note-view.ts";
import { SaveLoop } from "../../../extensions/notes/browser/save-loop.ts";
import type { NoteConflict, NoteTextChange, SaveNoteResult } from "../../../extensions/notes/types.ts";
import { installDOM } from "../../../packages/notes/test/dom.ts";
import { FakeDesktop } from "./page-desktop-fake.ts";

interface PendingSave {
    readonly rev: number;
    readonly text: string;
    readonly resolve: (result: SaveNoteResult) => void;
}

function success(rev: number, patch: readonly NoteTextChange[] | null = null, conflicts: readonly NoteConflict[] = []): SaveNoteResult {
    return {
        rev, merged: patch !== null, patch, conflicts,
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

    test("export failures show only the existing save error", async () => {
        const api = {} as NotesApi;
        const desktop = new FakeDesktop();
        desktop.saveFile = async () => { throw new Error("private transfer reason"); };
        const note = new NoteView(api, "note_1", { rev: 1, title: "Chart", text: "Friday" }, () => {}, desktop);
        document.body.append(note.element);
        try {
            const button = [...note.element.querySelectorAll("button")].find(element => element.textContent === "Export");
            expect(button).toBeDefined();
            button!.click();
            await settle();
            expect(note.element.querySelector(".notes-status")?.textContent).toBe("This file could not be saved.");
        } finally {
            note.destroy();
        }
    });

    test("@core Cmd+S saves immediately and shows returned conflict text", async () => {
        const calls: Array<{ rev: number; text: string }> = [];
        const conflict: NoteConflict = {
            id: 1, doc: "note_1", rev: 2, at: 0, blockId: "paragraph", kept: "Monday", base: "Friday", mine: "Friday with toast",
            suggested: null, author: "user", state: "open", createdAt: 1,
        };
        const nextConflict: NoteConflict = { ...conflict, id: 2, at: 1, blockId: null, mine: "Port\nside", kept: "" };
        const api = {
            save: async (_id: string, rev: number, text: string) => {
                calls.push({ rev, text });
                return success(2, [{ from: 0, to: text.length, insert: "Monday" }], [conflict, nextConflict]);
            },
        } as unknown as NotesApi;
        const note = new NoteView(api, "note_1", { rev: 1, title: "Chart", text: "Friday" }, () => {}, new FakeDesktop());
        document.body.append(note.element);
        try {
            const editor = EditorView.findFromDOM(note.element.querySelector(".cm-editor")!);
            expect(editor).not.toBeNull();
            editor!.dispatch({ changes: { from: 6, insert: " with toast" } });
            const event = new window.KeyboardEvent("keydown", { key: "s", metaKey: true, bubbles: true, cancelable: true });
            editor!.contentDOM.dispatchEvent(event);
            expect(event.defaultPrevented).toBe(true);
            expect(calls).toEqual([{ rev: 1, text: "Friday with toast" }]);
            await settle();
            expect(note.element.querySelector(".notes-notice")?.textContent).toContain("2 conflicts");
            const pairs = Array.from(note.element.querySelectorAll(".notes-conflict"));
            expect(pairs.map(pair => Array.from(pair.querySelectorAll("span"), label => label.textContent)))
                .toEqual([["Kept text", "Your text"], ["Kept text", "Your text"]]);
            expect(pairs.map(pair => Array.from(pair.querySelectorAll("pre"), content => content.textContent)))
                .toEqual([["Monday", "Friday with toast"], ["(deleted)", "Port\nside"]]);
        } finally {
            note.destroy();
        }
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
        await settle();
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
