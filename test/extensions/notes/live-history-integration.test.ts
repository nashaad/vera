import { expect, test } from "bun:test";
import { EditorView } from "@codemirror/view";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { NotesApi } from "../../../extensions/notes/browser/api.ts";
import { NoteView } from "../../../extensions/notes/browser/note-view.ts";
import { NotesStore } from "../../../extensions/notes/store.ts";
import type { ConflictChoice, NoteConflictUpdate } from "../../../extensions/notes/types.ts";
import { installDOM } from "../../../packages/notes/test/dom.ts";
import { FakeDesktop } from "./page-desktop-fake.ts";

async function settle(): Promise<void> {
    for (let i = 0; i < 40; i++) await Promise.resolve();
}

class Clock {
    time = 0;
    private next = 0;
    private tasks = new Map<number, { at: number; run: () => void }>();
    now = () => this.time;
    setTimer = (run: () => void, delay: number): ReturnType<typeof setTimeout> => {
        const id = ++this.next;
        this.tasks.set(id, { at: this.time + delay, run });
        return id as unknown as ReturnType<typeof setTimeout>;
    };
    clearTimer = (id: ReturnType<typeof setTimeout>) => { this.tasks.delete(id as unknown as number); };
    async tick(): Promise<void> {
        this.time += 1000;
        for (const [id, task] of this.tasks) {
            if (task.at <= this.time) {
                this.tasks.delete(id);
                task.run();
            }
        }
        await settle();
    }
    get pending(): number { return this.tasks.size; }
}

interface Page {
    store: NotesStore;
    id: string;
    note: NoteView;
    editor: EditorView;
    clock: Clock;
    desktop: FakeDesktop;
}

async function withPage(
    text: string,
    run: (page: Page) => Promise<void>,
    delayChanges?: (result: ReturnType<NotesStore["changes"]>) => Promise<ReturnType<NotesStore["changes"]>>,
): Promise<void> {
    const restoreDOM = installDOM();
    const root = mkdtempSync(join(tmpdir(), "notes-live-history-"));
    const clock = new Clock();
    const desktop = new FakeDesktop();
    let store: NotesStore | undefined;
    let note: NoteView | undefined;
    try {
        store = NotesStore.open(join(root, "notes.db"));
        const db = store;
        const created = db.create({ title: "Crow chart", text, author: "person" });
        const api = {
            head: async (id: string) => db.headState(id),
            changes: async (id: string, from: number) => {
                const result = db.changes(id, from);
                return delayChanges ? delayChanges(result) : result;
            },
            save: async (id: string, baseRev: number, value: string, updates?: readonly NoteConflictUpdate[]) => db.save({ id, baseRev, text: value, author: "person", conflictUpdates: updates }),
            conflicts: async (id: string) => ({ conflicts: db.conflicts(id, { state: "open" }).conflicts, next_before: null }),
            resolve: async (conflict: number, choice: ConflictChoice, text?: string) => db.resolve({ conflict, choice, text, author: "person" }),
            rename: async (id: string, title: string) => { db.rename(id, title); return {}; },
            history: async (id: string, before?: number) => {
                const page = db.history(id, { before });
                return { revisions: page.revisions, next_before: page.nextBefore };
            },
            revision: async (id: string, rev: number) => ({ text: db.revision(id, rev) }),
            restore: async (id: string, rev: number) => db.restore({ id, rev, author: "person" }),
            read: async (id: string) => {
                const current = db.read(id)!;
                return { rev: current.headRev, title: current.title, text: current.text };
            },
        } as unknown as NotesApi;
        desktop.setDraftAvailable(true);
        note = new NoteView(api, created.id, { title: created.title, text, rev: created.headRev }, () => {}, desktop, { pollTiming: clock });
        document.body.append(note.element);
        const editor = EditorView.findFromDOM(note.element.querySelector(".cm-editor")!);
        if (!editor) throw new Error("Editor not found");
        await run({ store: db, id: created.id, note, editor, clock, desktop });
    } finally {
        note?.destroy();
        expect(clock.pending).toBe(0);
        expect(desktop.listenerCount).toBe(0);
        store?.close();
        rmSync(root, { recursive: true, force: true });
        restoreDOM();
    }
}

function button(root: Element, text: string): HTMLButtonElement {
    const found = Array.from(root.querySelectorAll<HTMLButtonElement>("button"))
        .find(item => item.textContent?.includes(text));
    if (!found) throw new Error(`Missing button ${text}`);
    return found;
}

function expectChips(note: NoteView, desktop: FakeDesktop): void {
    const chips = note.element.querySelector<HTMLElement>(".notes-draft-chips");
    expect(chips).not.toBeNull();
    expect(chips!.hidden).toBe(false);
    expect(chips!.querySelectorAll("button")).toHaveLength(4);
    button(chips!, "Capture an idea").click();
    expect(desktop.drafts.at(-1)).toBe('Help me capture an idea in my note "Crow chart".');
}

test("@core a table cell edit saves to the store and appears as one history change", async () => {
    const base = "intro\n\n| Name | Count |\n| --- | --- |\n| crow | 2 |\n| nest | 3 |\n\nafter\n";
    const updated = base.replace("crow", "raven");
    await withPage(base, async ({ store, id, note }) => {
        const cells = note.element.querySelectorAll<HTMLElement>(".notes-table th, .notes-table td");
        expect(cells).toHaveLength(6);
        cells[2]!.dispatchEvent(new window.MouseEvent("mousedown", { bubbles: true, cancelable: true }));
        const input = document.querySelector<HTMLInputElement>(".notes-cell-input")!;
        expect(input).not.toBeNull();
        input.value = "raven";
        input.dispatchEvent(new window.Event("input", { bubbles: true }));
        expect(note.text()).toBe(updated);
        expect(await note.flush()).toBe(true);
        expect(store.read(id)!.text).toBe(updated);
        expect(store.revision(id, 1)).toBe(base);
        button(note.element, "History").click();
        await settle();
        const diff = note.element.querySelector(".notes-history-diff")!;
        expect(diff.querySelector("del")?.textContent).toBe("crow");
        expect(diff.querySelector("ins")?.textContent).toBe("raven");
        expect(diff.querySelectorAll("del")).toHaveLength(1);
        expect(diff.querySelectorAll("ins")).toHaveLength(1);
    });
});

test("@core live conflict blocks History until resolved while keeping the draft and chips", async () => {
    const base = "Crow sails north\n\nTreasure waits ashore\n";
    const mine = "Crow sails west\n\nTreasure waits ashore\n";
    const theirs = "Crow sails east\n\nTreasure waits ashore\n";
    await withPage(base, async ({ store, id, note, editor, clock, desktop }) => {
        editor.dispatch({ changes: { from: 0, to: "Crow sails north".length, insert: "Crow sails west" } });
        store.save({ id, baseRev: 1, text: theirs, author: "agent:deck" });
        await clock.tick();
        expect(editor.state.doc.toString()).toBe(mine);
        expect(note.element.querySelectorAll(".notes-conflict-box")).toHaveLength(1);
        expectChips(note, desktop);
        button(note.element, "History").click();
        await settle();
        expect(note.element.querySelector(".notes-history")).toBeNull();
        expect(note.element.querySelector<HTMLElement>(".notes-editor-content")!.hidden).toBe(false);
        expect(editor.state.doc.toString()).toBe(mine);
        expectChips(note, desktop);
        button(note.element.querySelector(".notes-conflict-box")!, "Use mine").click();
        await settle();
        expect(note.element.querySelectorAll(".notes-conflict-box")).toHaveLength(0);
        button(note.element, "History").click();
        await settle();
        expect(note.element.querySelector(".notes-history")).not.toBeNull();
        expect(note.element.querySelector<HTMLElement>(".notes-editor-content")!.hidden).toBe(true);
        expect(store.read(id)!.text).toBe(mine);
        expectChips(note, desktop);
    });
});

test("@core a delayed live poll cannot overwrite a restored revision and polling resumes", async () => {
    const base = "Crow sails north\n\nTreasure waits ashore\n";
    const remote = "Crow sails east\n\nTreasure waits ashore\n";
    const later = "Crow sails north\n\nTreasure waits aboard\n";
    let release: (() => void) | undefined;
    let delayed = false;
    const gate = new Promise<void>(resolve => { release = resolve; });
    try {
        await withPage(base, async ({ store, id, note, editor, clock, desktop }) => {
            store.save({ id, baseRev: 1, text: remote, author: "agent:deck" });
            await clock.tick();
            expect(delayed).toBe(true);
            expect(editor.state.doc.toString()).toBe(base);
            button(note.element, "History").click();
            await settle();
            expect(note.element.querySelector(".notes-history")).not.toBeNull();
            expectChips(note, desktop);
            button(note.element.querySelector(".notes-history")!, "rev 1").click();
            await settle();
            button(note.element.querySelector(".notes-history")!, "Restore as new revision").click();
            await settle();
            expect(store.read(id)).toMatchObject({ headRev: 3, text: base });
            expect(editor.state.doc.toString()).toBe(base);
            expect(note.element.querySelector(".notes-history")).toBeNull();
            expectChips(note, desktop);
            release!();
            await settle();
            expect(editor.state.doc.toString()).toBe(base);
            expect(store.read(id)!.text).toBe(base);
            store.save({ id, baseRev: 3, text: later, author: "agent:deck" });
            await clock.tick();
            expect(editor.state.doc.toString()).toBe(later);
            expect(store.read(id)!.text).toBe(later);
            expectChips(note, desktop);
        }, async result => {
            if (!delayed) {
                delayed = true;
                await gate;
            }
            return result;
        });
    } finally {
        release?.();
    }
});
