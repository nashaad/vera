import { expect, test } from "bun:test";
import { forceParsing } from "@codemirror/language";
import { Compartment, EditorState, Prec } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import type { NotesApi } from "../../../extensions/notes/browser/api.ts";
import { EditorBuffer } from "../../../extensions/notes/browser/editor-buffer.ts";
import { NoteView } from "../../../extensions/notes/browser/note-view.ts";
import { installDOM } from "../../../packages/notes/test/dom.ts";
import { FakeDesktop } from "./page-desktop-fake.ts";

test("@core page read-only transitions disable an active table grid", () => {
    const restore = installDOM();
    const editable = new Compartment();
    const text = "Intro\n\n| Item |\n| --- |\n| crow |";
    const parent = document.createElement("div");
    document.body.append(parent);
    const buffer = new EditorBuffer(parent, text, () => {}, undefined, [
        Prec.high(editable.of([EditorState.readOnly.of(false), EditorView.editable.of(true)])),
    ]);
    const openCell = (): void => {
        parent.querySelector("td")!.dispatchEvent(new window.MouseEvent("mousedown", { bubbles: true, cancelable: true }));
    };
    const input = (): HTMLInputElement | null => document.querySelector<HTMLInputElement>(".notes-cell-input");
    try {
        expect(forceParsing(buffer.view, buffer.view.state.doc.length, 2000)).toBe(true);
        openCell();
        expect(input() !== null).toBe(true);
        buffer.setReadOnly(true);
        expect(buffer.view.state.readOnly).toBe(true);
        expect(input() === null).toBe(true);
        openCell();
        expect(input() === null).toBe(true);
        buffer.setReadOnly(false);
        expect(buffer.view.state.readOnly).toBe(false);
        openCell();
        const stale = input()!;
        buffer.view.dispatch({ effects: editable.reconfigure([EditorState.readOnly.of(true), EditorView.editable.of(false)]) });
        expect(buffer.view.state.readOnly).toBe(true);
        expect(input() === null).toBe(true);
        stale.value = "raven";
        stale.dispatchEvent(new window.Event("input"));
        expect(buffer.getText()).toBe(text);
    } finally {
        buffer.destroy();
        restore();
    }
});

test("@core table link and context menu use the cell source position", async () => {
    const restore = installDOM();
    const targets: string[] = [];
    const requested: number[] = [];
    const text = "Intro\n\n| Name | Link |\n| --- | --- |\n| Crow | [[Chart]] |";
    const api = {
        backlinks: async () => ({ backlinks: [], next_cursor: null }),
        resolveLink: async (target: string) => { targets.push(target); return { status: "missing" }; },
        blockId: async (_id: string, _rev: number, paragraph: number) => {
            requested.push(paragraph);
            return { block_id: "abc123", rev: 1, patch: null };
        },
        read: async () => ({ rev: 1, title: "Crow", text }),
    } as unknown as NotesApi;
    Object.defineProperty(navigator, "platform", { configurable: true, value: "MacIntel" });
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText: async () => {} } });
    const note = new NoteView(api, "note_1", { rev: 1, title: "Crow", text }, () => {}, new FakeDesktop());
    document.body.append(note.element);
    try {
        const editor = EditorView.findFromDOM(note.element.querySelector(".cm-editor")!)!;
        editor.posAtCoords = () => 0;
        const cell = document.createElement("span");
        cell.dataset.noteFrom = String(text.indexOf("[[Chart]]"));
        const link = document.createElement("span");
        link.textContent = "Chart";
        cell.append(link);
        editor.contentDOM.append(cell);
        link.dispatchEvent(new window.MouseEvent("click", { bubbles: true, cancelable: true, metaKey: true }));
        cell.remove();
        for (let i = 0; i < 20; i++) await Promise.resolve();
        expect(targets).toEqual(["Chart"]);
        editor.contentDOM.append(cell);
        link.dispatchEvent(new window.MouseEvent("contextmenu", { bubbles: true, cancelable: true }));
        cell.remove();
        (note.element.querySelector('.notes-context-menu [role="menuitem"]') as HTMLButtonElement).click();
        for (let i = 0; i < 80; i++) await Promise.resolve();
        expect({ requested, status: note.element.querySelector(".notes-status")?.textContent }).toEqual({ requested: [2], status: "Link copied." });
    } finally {
        note.destroy();
        restore();
    }
});
