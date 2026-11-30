import { expect, test } from "bun:test";
import { EditorView } from "@codemirror/view";
import type { NotesApi } from "../../../extensions/notes/browser/api.ts";
import { HistoryView } from "../../../extensions/notes/browser/history-view.ts";
import { NoteView } from "../../../extensions/notes/browser/note-view.ts";
import type { SaveNoteResult } from "../../../extensions/notes/types.ts";
import { installDOM } from "../../../packages/notes/test/dom.ts";
import { FakeDesktop } from "./page-desktop-fake.ts";

async function settle(): Promise<void> {
    for (let index = 0; index < 60; index++) await Promise.resolve();
}

function result(rev: number): SaveNoteResult {
    return {
        rev, merged: false, patch: null, conflicts: [], broken_links: [], broken_links_total: 0,
        ids: { aliases: [], deletedIds: [], strippedIds: [], duplicates: [] },
    };
}

function display(note: NoteView): { rev: string | null | undefined; status: string | null | undefined } {
    return {
        rev: note.element.querySelector(".notes-revision")?.textContent,
        status: note.element.querySelector(".notes-status")?.textContent,
    };
}

test("saved revision stays unchanged during edits and pending saves, then follows the returned revision", async () => {
    const restoreDOM = installDOM();
    let finish: ((value: SaveNoteResult) => void) | undefined;
    const calls: Array<[number, string]> = [];
    const api = {
        backlinks: async () => ({ backlinks: [], next_cursor: null }),
        save: (_id: string, rev: number, text: string) => {
            calls.push([rev, text]);
            return new Promise<SaveNoteResult>(resolve => { finish = resolve; });
        },
    } as unknown as NotesApi;
    const note = new NoteView(api, "note_1", { rev: 7, title: "Chart", text: "Crow" }, () => {}, new FakeDesktop());
    document.body.append(note.element);
    const revisions = new MutationObserver(() => {});
    revisions.observe(note.element.querySelector(".notes-revision")!, { childList: true, characterData: true, subtree: true });
    try {
        expect(display(note)).toEqual({ rev: "rev 7", status: "Saved" });
        const editor = EditorView.findFromDOM(note.element.querySelector(".cm-editor")!)!;
        editor.dispatch({ changes: { from: 4, insert: " sails" } });
        expect(display(note)).toEqual({ rev: "rev 7", status: "Unsaved" });
        expect(revisions.takeRecords()).toHaveLength(0);
        const saving = note.flush();
        expect(calls).toEqual([[7, "Crow sails"]]);
        expect(revisions.takeRecords()).toHaveLength(0);
        expect(display(note)).toEqual({ rev: "rev 7", status: "Saving" });
        finish!(result(11));
        expect(await saving).toBe(true);
        expect(display(note)).toEqual({ rev: "rev 11", status: "Saved" });
    } finally {
        revisions.disconnect();
        note.destroy();
        restoreDOM();
    }
});

test("a failed save keeps the saved revision and existing failure text", async () => {
    const restoreDOM = installDOM();
    const api = {
        backlinks: async () => ({ backlinks: [], next_cursor: null }),
        save: async () => { throw new Error("Try again later"); },
    } as unknown as NotesApi;
    const note = new NoteView(api, "note_1", { rev: 4, title: "Chart", text: "Crow" }, () => {}, new FakeDesktop());
    document.body.append(note.element);
    try {
        const editor = EditorView.findFromDOM(note.element.querySelector(".cm-editor")!)!;
        editor.dispatch({ changes: { from: 4, insert: " sails" } });
        expect(await note.flush()).toBe(false);
        expect(display(note)).toEqual({ rev: "rev 4", status: "Save failed: Try again later. Press Ctrl+S to retry." });
    } finally {
        note.destroy();
        restoreDOM();
    }
});

test("a remote head poll updates the displayed saved revision", async () => {
    const restoreDOM = installDOM();
    let timer: (() => void) | undefined;
    let now = 0;
    const calls: Array<[string, number]> = [];
    const api = {
        backlinks: async () => ({ backlinks: [], next_cursor: null }),
        head: async () => ({ rev: 9, title: "Chart", image_version: 0, conflict_version: "0" }),
        conflicts: async () => ({ conflicts: [], next_before: null }),
        changes: async (id: string, from: number) => {
            calls.push([id, from]);
            return { rev: 9, text: "Crow sails", marks: [] };
        },
    } as unknown as NotesApi;
    const note = new NoteView(api, "note_1", { rev: 7, title: "Chart", text: "Crow" }, () => {}, new FakeDesktop(), {
        pollTiming: {
            now: () => now,
            setTimer: callback => { timer = callback; return 1 as unknown as ReturnType<typeof setTimeout>; },
            clearTimer: () => { timer = undefined; },
        },
    });
    document.body.append(note.element);
    try {
        expect(display(note)).toEqual({ rev: "rev 7", status: "Saved" });
        expect(timer).toBeDefined();
        now = 1000;
        timer!();
        await settle();
        expect(calls).toEqual([["note_1", 7]]);
        expect(note.text()).toBe("Crow sails");
        expect(display(note)).toEqual({ rev: "rev 9", status: "Saved" });
    } finally {
        note.destroy();
        restoreDOM();
    }
});

test("history revision row groups revision, author, kind and relative time", async () => {
    const restoreDOM = installDOM();
    const createdAt = Date.now() - 120_000;
    const api = {
        history: async () => ({ revisions: [{ rev: 8, author: "person", kind: "save", createdAt }], next_before: null }),
        revision: async () => ({ text: "Crow" }),
    } as unknown as NotesApi;
    const history = new HistoryView(api, "note_1", async () => {});
    document.body.append(history.element);
    try {
        history.open();
        await settle();
        const rows = history.element.querySelectorAll(".notes-history-row");
        expect(rows).toHaveLength(1);
        const row = rows[0]!;
        expect(row.querySelector("strong")?.textContent).toBe("rev 8");
        expect(row.querySelector(".notes-history-author")?.textContent).toBe("person · save");
        const time = row.querySelector<HTMLElement>(".notes-row-date")!;
        expect(time.textContent).toBe("2m");
        expect(time.title).toBe(new Date(createdAt).toLocaleString());
        expect(row.textContent).not.toContain("\n");
    } finally {
        history.destroy();
        restoreDOM();
    }
});
