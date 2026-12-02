import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { EditorView } from "@codemirror/view";
import type { NotesApi } from "../../../extensions/notes/browser/api.ts";
import { mount } from "../../../extensions/notes/browser/main.ts";
import { NoteView } from "../../../extensions/notes/browser/note-view.ts";
import { installDOM } from "../../../packages/notes/test/dom.ts";
import { CONTEXT_ITEM_SIZE_LIMIT } from "../../../src/attachments/file-limits.ts";
import { FakeDesktop } from "./page-desktop-fake.ts";

async function settle(): Promise<void> {
    for (let i = 0; i < 3; i++) await new Promise((resolve) => setTimeout(resolve, 0));
}

function editorFor(note: NoteView): EditorView {
    const editor = EditorView.findFromDOM(note.element.querySelector(".cm-editor")!);
    if (editor === null) throw new Error("Missing editor");
    return editor;
}

describe("Notes page draft and context", () => {
    let restoreDOM: () => void;
    const originalFetch = globalThis.fetch;

    beforeEach(() => {
        restoreDOM = installDOM();
    });

    afterEach(() => {
        globalThis.fetch = originalFetch;
        restoreDOM();
    });

    test("@core registers only an open note and offers each draft without attaching context", async () => {
        const desktop = new FakeDesktop();
        desktop.setDraftAvailable(true);
        const root = document.createElement("div");
        document.body.append(root);
        const summaries = ["Map", "Trail"].map((title, index) => ({
            id: `note_${index + 1}`, title, kind: "markdown", headRev: 1,
            bytes: 6, createdAt: 1, updatedAt: 1, deletedAt: null,
        }));
        globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
            const action = String(input).split("/").pop();
            const request = JSON.parse(String(init?.body));
            if (action === "library") return Response.json([]);
            if (action === "discover") return Response.json({ notes: summaries, nextOffset: null, sort: "relevance" });
            if (action === "conflicts") return Response.json({ conflicts: [], next_before: null });
            if (action === "read") {
                const title = summaries.find((note) => note.id === request.id)?.title;
                return Response.json({ rev: 1, title, text: `${title} text` });
            }
            throw new Error(`Unexpected request: ${action}`);
        }) as typeof fetch;
        const stop = mount(root, { api: "/notes/", desktop });
        try {
            await settle();
            expect(root.querySelector(".notes-draft-chips")).toBeNull();
            expect(desktop.provider).toBeUndefined();
            (root.querySelectorAll<HTMLButtonElement>(".notes-row")[0]!).click();
            await settle();
            const group = root.querySelector<HTMLElement>(".notes-draft-chips")!;
            expect(group.hidden).toBe(false);
            expect(group.getAttribute("aria-label")).toBe("Draft about this note");
            expect(await desktop.provider?.()).toEqual({ label: "Map", text: "Map text" });
            const provider = desktop.provider;
            const buttons = Array.from(group.querySelectorAll("button"));
            expect(buttons.map((button) => button.textContent)).toEqual([
                "Capture an idea", "Save an observation", "Develop this later", "Turn it into a brief",
            ]);
            for (const button of buttons) {
                expect(button.type).toBe("button");
                expect(button.tabIndex).toBe(0);
                button.click();
            }
            expect(desktop.drafts).toEqual([
                'Help me capture an idea in my note "Map".',
                'Help me save an observation in my note "Map".',
                'Help me develop my note "Map" later.',
                'Help me turn my note "Map" into a brief.',
            ]);
            expect(desktop.provider).toBe(provider);
            expect(desktop.providerCalls).toBe(1);
            desktop.setDraftAvailable(false);
            expect(group.hidden).toBe(true);
            desktop.setDraftAvailable(true);
            expect(group.hidden).toBe(false);
            (root.querySelectorAll<HTMLButtonElement>(".notes-row")[1]!).click();
            await settle();
            expect(desktop.listenerCount).toBe(1);
            expect(await desktop.provider?.()).toEqual({ label: "Trail", text: "Trail text" });
            root.querySelectorAll<HTMLButtonElement>(".notes-draft-chips button")[0]!.click();
            expect(desktop.drafts.at(-1)).toBe('Help me capture an idea in my note "Trail".');
        } finally {
            stop();
            await settle();
        }
        expect(desktop.provider).toBeUndefined();
        expect(desktop.listenerCount).toBe(0);
    });

    test("history and restore keep draft chips attached to the open note", async () => {
        const desktop = new FakeDesktop();
        desktop.setDraftAvailable(true);
        const restored: number[] = [];
        const api = {
            history: async () => ({
                revisions: [{ doc: "note_1", rev: 1, baseRev: 0, author: "person", kind: "create", createdAt: 1 }],
                next_before: null,
            }),
            revision: async () => ({ text: "Earlier" }),
            restore: async (_id: string, rev: number) => { restored.push(rev); return { rev: 3 }; },
            read: async () => ({ rev: 3, title: "Map", text: "Earlier" }),
        } as unknown as NotesApi;
        const note = new NoteView(api, "note_1", { rev: 2, title: "Map", text: "Current" }, () => {}, desktop);
        document.body.append(note.element);
        try {
            const chips = note.element.querySelector<HTMLElement>(".notes-draft-chips")!;
            const editor = note.element.querySelector<HTMLElement>(".notes-editor-content")!;
            expect(chips.hidden).toBe(false);
            const history = Array.from(note.element.querySelectorAll<HTMLButtonElement>(".notes-tabs button"))
                .find((button) => button.textContent === "History")!;
            history.click();
            await settle();
            expect(editor.hidden).toBe(true);
            expect(chips.hidden).toBe(false);
            const restore = Array.from(note.element.querySelectorAll<HTMLButtonElement>(".notes-history button"))
                .find((button) => button.textContent === "Restore as new revision")!;
            expect(restore).toBeDefined();
            restore.click();
            await settle();
            expect(restored).toEqual([1]);
            expect(note.element.querySelector(".notes-history")).toBeNull();
            expect(editor.hidden).toBe(false);
            expect(chips.hidden).toBe(false);
            expect(note.contextItem()).toEqual({ label: "Map", text: "Earlier" });
        } finally {
            note.destroy();
        }
        expect(desktop.listenerCount).toBe(0);
    });

    test("@core uses the current selection and unsaved text with the current title", () => {
        const desktop = new FakeDesktop();
        const api = {} as NotesApi;
        const note = new NoteView(api, "note_1", { rev: 1, title: "Map", text: "North\r\nSouth" }, () => {}, desktop);
        document.body.append(note.element);
        try {
            const editor = editorFor(note);
            const title = note.element.querySelector<HTMLInputElement>(".notes-title")!;
            title.value = "New map";
            editor.dispatch({ changes: { from: 0, insert: "The " } });
            expect(note.contextItem()).toEqual({ label: "New map", text: "The North\r\nSouth" });
            editor.dispatch({ selection: { anchor: 4, head: 15 } });
            expect(note.contextItem()).toEqual({ label: "New map", text: "North\r\nSouth" });
        } finally {
            note.destroy();
        }
    });

    test("@core honors the byte limit without truncating the note or a selection", () => {
        const desktop = new FakeDesktop();
        const api = {} as NotesApi;
        const title = "🗺";
        const text = "é".repeat((CONTEXT_ITEM_SIZE_LIMIT - 4) / 2);
        const note = new NoteView(api, "note_1", { rev: 1, title, text }, () => {}, desktop);
        document.body.append(note.element);
        try {
            const editor = editorFor(note);
            expect(note.contextItem()).toEqual({ label: title, text });
            editor.dispatch({ changes: { from: 0, insert: "é" } });
            expect(note.contextItem()).toBeUndefined();
            const notice = note.element.querySelector<HTMLElement>(".notes-context-notice")!;
            expect(notice.hidden).toBe(false);
            expect(notice.textContent).toBe("Note is too large. Select text to add to context.");
            editor.dispatch({ selection: { anchor: 0, head: 3 } });
            expect(note.contextItem()).toEqual({ label: title, text: "ééé" });
            expect(notice.hidden).toBe(true);
            editor.dispatch({ selection: { anchor: 0, head: editor.state.doc.length } });
            expect(note.contextItem()).toBeUndefined();
            expect(notice.textContent).toBe("Selection is too large. Select less text.");
        } finally {
            note.destroy();
        }
    });
});
