import { expect, test } from "bun:test";
import { EditorView } from "@codemirror/view";
import { NoteView } from "../../../extensions/notes/browser/note-view.ts";
import type { NotesApi } from "../../../extensions/notes/browser/api.ts";
import { mount } from "../../../extensions/notes-source/browser/main.ts";
import { installDOM } from "../../../packages/notes/test/dom.ts";
import { FakeDesktop } from "./page-desktop-fake.ts";

const tick = async () => { for (let i = 0; i < 20; i++) await Promise.resolve(); };

test("the note text has a name distinct from its title", () => {
    const restore = installDOM();
    const note = new NoteView({} as NotesApi, "n", { title: "Crow", text: "Sails", rev: 1 }, () => {}, new FakeDesktop());
    document.body.append(note.element);
    try {
        const title = note.element.querySelector<HTMLInputElement>('[aria-label="Note title"]')!;
        const content = note.element.querySelector<HTMLElement>('.cm-content')!;
        expect(title.value).toBe("Crow");
        expect(content.getAttribute("aria-label")).toBe("Note text");
        expect(EditorView.findFromDOM(content)!.state.doc.toString()).toBe("Sails");
    } finally { note.destroy(); restore(); }
});

test("tabs expose relations and keyboard selection", async () => {
    const restore = installDOM();
    const api = { history: async () => ({ revisions: [], next_before: null }) } as unknown as NotesApi;
    const note = new NoteView(api, "n", { title: "Crow", text: "Sails", rev: 1 }, () => {}, new FakeDesktop());
    document.body.append(note.element);
    try {
        const tabs = note.element.querySelector('[role="tablist"]')!;
        expect(tabs).not.toBeNull();
        const [first, second] = Array.from(tabs.querySelectorAll<HTMLButtonElement>('[role="tab"]'));
        expect([first!.getAttribute("aria-selected"), second!.getAttribute("aria-selected")]).toEqual(["true", "false"]);
        expect([first!.tabIndex, second!.tabIndex]).toEqual([0, -1]);
        const editor = EditorView.findFromDOM(note.element.querySelector('.cm-editor')!)!;
        editor.dispatch({ selection: { anchor: 1, head: 4 } });
        expect((tabs as HTMLElement).hidden).toBe(true);
        const more = note.element.querySelector<HTMLButtonElement>('button[aria-label="More"]')!;
        more.click();
        const action = Array.from(note.element.querySelectorAll<HTMLButtonElement>('[role="menuitem"]'))
            .find(item => item.textContent === "History")!;
        action.click();
        expect((tabs as HTMLElement).hidden).toBe(false);
        await tick();
        expect(document.activeElement).toBe(second!);
        expect(second!.getAttribute("aria-selected")).toBe("true");
        const panel = document.getElementById(second!.getAttribute("aria-controls")!);
        expect(panel?.getAttribute("role")).toBe("tabpanel");
        expect(panel?.getAttribute("aria-labelledby")).toBe(second!.id);
        expect(panel?.classList.contains("notes-history-panel")).toBe(true);
        expect(panel?.getAttribute("style")).toBeNull();
        second!.dispatchEvent(new KeyboardEvent("keydown", { key: "Home", bubbles: true, cancelable: true }));
        await tick();
        expect(document.activeElement).toBe(editor.contentDOM);
        expect(first!.getAttribute("aria-selected")).toBe("true");
        expect([editor.state.selection.main.anchor, editor.state.selection.main.head]).toEqual([1, 4]);
        first!.dispatchEvent(new KeyboardEvent("keydown", { key: "End", bubbles: true, cancelable: true }));
        await tick();
        expect(second!.getAttribute("aria-selected")).toBe("true");
        second!.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowLeft", bubbles: true, cancelable: true }));
        expect(first!.getAttribute("aria-selected")).toBe("true");
    } finally { note.destroy(); restore(); }
});

test("Note stays selected when the History transition is interrupted", async () => {
    const restore = installDOM();
    let release!: (value: unknown) => void;
    const api = { save: () => new Promise(resolve => { release = resolve; }) } as unknown as NotesApi;
    const note = new NoteView(api, "n", { title: "Crow", text: "Sails", rev: 1 }, () => {}, new FakeDesktop());
    document.body.append(note.element);
    try {
        const editor = EditorView.findFromDOM(note.element.querySelector('.cm-editor')!)!;
        editor.dispatch({ changes: { from: 5, insert: " north" } });
        const [first, second] = Array.from(note.element.querySelectorAll<HTMLButtonElement>('[role="tab"]'));
        second!.focus(); second!.click();
        await tick();
        expect(first!.getAttribute("aria-selected")).toBe("true");
        expect((note.element.querySelector('.notes-note-body') as HTMLElement).hidden).toBe(true);
        expect((note.element.querySelector('.notes-editor-content') as HTMLElement).hidden).toBe(true);
        first!.focus(); first!.click();
        expect((note.element.querySelector('.notes-note-body') as HTMLElement).hidden).toBe(false);
        expect((note.element.querySelector('.notes-editor-content') as HTMLElement).hidden).toBe(false);
        release({ rev: 2, patch: null, conflicts: [], ids: {}, merged: false });
        await tick();
        expect(first!.getAttribute("aria-selected")).toBe("true");
        expect(document.activeElement).toBe(editor.contentDOM);
        expect(note.text()).toBe("Sails north");
    } finally { note.destroy(); restore(); }
});

test("focus returns to Note when saving before History fails", async () => {
    const restore = installDOM();
    const api = { save: async () => { throw new Error("disk full"); } } as unknown as NotesApi;
    const note = new NoteView(api, "n", { title: "Crow", text: "Sails", rev: 1 }, () => {}, new FakeDesktop());
    document.body.append(note.element);
    try {
        const editor = EditorView.findFromDOM(note.element.querySelector('.cm-editor')!)!;
        editor.dispatch({ changes: { from: 5, insert: " north" } });
        const [first, second] = Array.from(note.element.querySelectorAll<HTMLButtonElement>('[role="tab"]'));
        second!.focus(); second!.click(); await tick();
        expect(first!.getAttribute("aria-selected")).toBe("true");
        expect(document.activeElement).toBe(editor.contentDOM);
        expect((note.element.querySelector('.notes-note-body') as HTMLElement).hidden).toBe(false);
        expect((note.element.querySelector('.notes-editor-content') as HTMLElement).hidden).toBe(false);
        expect(note.text()).toBe("Sails north");
    } finally { note.destroy(); restore(); }
});

test("the source contenteditable has a Markdown source name", async () => {
    const restore = installDOM();
    const previous = globalThis.fetch;
    globalThis.fetch = (async () => Response.json({ title: "Crow", text: "Sails", rev: 1 })) as unknown as typeof fetch;
    let close: (() => void) | undefined;
    try {
        window.history.replaceState(null, "", "?note=note_01ARZ3NDEKTSV4RRFFQ69G5FAV");
        const root = document.createElement("div"); document.body.append(root);
        close = mount(root, { api: "/api/" });
        await tick();
        const content = root.querySelector<HTMLElement>('.cm-content')!;
        expect(content.getAttribute("aria-label")).toBe("Markdown source");
        expect(EditorView.findFromDOM(content)!.state.doc.toString()).toBe("Sails");
        expect(root.querySelector('.notes-source-title')?.textContent).toBe("Crow");
    } finally { close?.(); globalThis.fetch = previous; restore(); }
});
