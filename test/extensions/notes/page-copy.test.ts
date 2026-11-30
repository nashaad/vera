import { expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { EditorView } from "@codemirror/view";

import type { NotesApi } from "../../../extensions/notes/browser/api.ts";
import { NoteView } from "../../../extensions/notes/browser/note-view.ts";
import { NotesStore } from "../../../extensions/notes/store.ts";
import { installDOM } from "../../../packages/notes/test/dom.ts";
import { FakeDesktop } from "./page-desktop-fake.ts";

async function settle(): Promise<void> {
    await Promise.resolve();
    await Promise.resolve();
}

test("@core copy failure shows a selectable link and keeps its saved block ID", async () => {
    const directory = mkdtempSync(join(tmpdir(), "vera-note-copy-"));
    const path = join(directory, "notes.sqlite");
    const restoreDOM = installDOM();
    let store = NotesStore.open(path);
    let rejectCopy = true;
    const attempts: string[] = [];
    Object.defineProperty(navigator, "clipboard", {
        configurable: true,
        value: { writeText: async (link: string) => {
            attempts.push(link);
            if (rejectCopy) throw new Error("private clipboard failure");
        } },
    });
    const created = store.create({ title: "Crow <chart>]", text: "Sails north", author: "person" });
    const api = {
        backlinks: async () => ({ backlinks: [], next_cursor: null }),
        read: async (id: string) => {
            const current = store.read(id)!;
            return { rev: current.headRev, title: current.title, text: current.text };
        },
        blockId: async (id: string, baseRev: number, paragraph: number) => {
            const result = store.blockId({ id, baseRev, paragraph, author: "person" });
            return { block_id: result.blockId, rev: result.rev, patch: result.patch };
        },
    } as unknown as NotesApi;
    const note = new NoteView(api, created.id, { rev: 1, title: created.title, text: created.text }, () => {}, new FakeDesktop());
    document.body.append(note.element);
    try {
        const editor = EditorView.findFromDOM(note.element.querySelector(".cm-editor")!)!;
        editor.posAtCoords = () => 0;
        const copy = () => {
            editor.contentDOM.dispatchEvent(new window.MouseEvent("contextmenu", { bubbles: true, cancelable: true }));
            (note.element.querySelector('.notes-context-menu [role="menuitem"]') as HTMLButtonElement).click();
        };
        copy();
        const notice = note.element.querySelector(".notes-copy-notice") as HTMLElement;
        for (let attempt = 0; attempt < 100 && notice.hidden; attempt++) await settle();
        const link = notice.querySelector("pre")!;
        expect(notice.hidden).toBe(false);
        expect(notice.querySelector("p")?.textContent).toBe("The link could not be copied.");
        expect(note.element.querySelector(".notes-status")?.textContent).toBe("The link could not be copied.");
        expect(note.element.textContent).not.toContain("private clipboard failure");
        expect(link.textContent).toMatch(/^\[\[Crow <chart>\\\]#\^[a-z0-9]{6}\]\]$/);
        expect(link.children).toHaveLength(0);
        expect(attempts).toEqual([link.textContent!]);
        const selection = window.getSelection()!;
        const range = document.createRange();
        range.selectNodeContents(link);
        selection.removeAllRanges();
        selection.addRange(range);
        expect(selection.toString()).toBe(link.textContent);
        const saved = store.read(created.id)!;
        expect(saved.text).toMatch(/\^[a-z0-9]{6}$/);
        store.close();
        store = NotesStore.open(path);
        expect(store.read(created.id)?.text).toBe(saved.text);
        rejectCopy = false;
        copy();
        for (let attempt = 0; attempt < 100 && attempts.length < 2; attempt++) await settle();
        await settle();
        expect(attempts).toEqual([link.textContent!, link.textContent!]);
        expect(notice.hidden).toBe(true);
        expect(note.element.querySelector(".notes-status")?.textContent).toBe("Link copied.");
        Reflect.deleteProperty(navigator, "clipboard");
        copy();
        for (let attempt = 0; attempt < 100 && notice.hidden; attempt++) await settle();
        expect(notice.hidden).toBe(false);
        expect(notice.querySelector("pre")?.textContent).toBe(attempts[0]);
        expect(store.read(created.id)?.text).toBe(saved.text);
    } finally {
        note.destroy();
        store.close();
        restoreDOM();
        rmSync(directory, { recursive: true, force: true });
    }
});
