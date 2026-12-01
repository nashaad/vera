import { expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { undo } from "@codemirror/commands";
import { EditorView } from "@codemirror/view";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { NotesApiError, type LeavingSave, type NotesApi } from "../../../extensions/notes/browser/api.ts";
import type { SaveLoop } from "../../../extensions/notes/browser/save-loop.ts";
import type { ConflictChoice, NoteConflictUpdate, NoteSaveEditor, SaveNoteResult } from "../../../extensions/notes/types.ts";
import { NoteView } from "../../../extensions/notes/browser/note-view.ts";
import { placeConflict } from "../../../extensions/notes/browser/conflict-placement.ts";
import { ConflictBuffer, UntrackedConflictError } from "../../../extensions/notes/browser/conflict-buffer.ts";
import type { ConflictSaveSnapshot } from "../../../extensions/notes/browser/conflict-save.ts";
import { ConflictChangedError, ConflictUnanchoredError, NotesStore } from "../../../extensions/notes/store.ts";
import { UPLOAD_OPEN_CONFLICTS_ERROR } from "../../../extensions/notes/upload-errors.ts";
import { parseWikiTarget } from "../../../extensions/notes/link-target.ts";
import { installDOM } from "../../../packages/notes/test/dom.ts";
import { FakeDesktop } from "./page-desktop-fake.ts";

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
        for (let i = 0; i < 30; i++) await Promise.resolve();
    }
}

async function settle(): Promise<void> {
    for (let i = 0; i < 60; i++) await Promise.resolve();
}

async function waitForStore(check: () => boolean): Promise<void> {
    for (let attempt = 0; attempt < 250; attempt++) {
        if (check()) return;
        await Bun.sleep(20);
    }
    throw new Error("Timed out waiting for the note store");
}

function failNextSaveMapping(note: NoteView): void {
    const saver = (note as unknown as { saver: { options: { captureSave(sent: string): ConflictSaveSnapshot } } }).saver;
    const capture = saver.options.captureSave;
    let fail = true;
    saver.options.captureSave = sent => {
        const snapshot = capture(sent);
        if (!fail) return snapshot;
        fail = false;
        return { ...snapshot, text: snapshot.text + " " };
    };
}

async function clickChoice(note: NoteView, label: string, text?: string): Promise<void> {
    const button = Array.from(note.element.querySelectorAll<HTMLButtonElement>(".notes-conflict-box button"))
        .find(item => item.textContent === label);
    expect(button).toBeDefined();
    expect(button!.disabled).toBe(false);
    button!.click();
    if (label === "Edit") {
        const textarea = note.element.querySelector<HTMLTextAreaElement>(".notes-conflict-editor textarea")!;
        textarea.value = text!;
        note.element.querySelector<HTMLButtonElement>(".notes-conflict-editor button")!.click();
    }
    await settle();
}

interface PageOptions {
    readonly beforeOpen?: (store: NotesStore, id: string) => void;
    readonly open?: (id: string, paragraph: number | null) => void;
    readonly beforeBlockId?: () => Promise<void>;
    readonly upload?: () => Promise<never>;
    readonly delayHead?: (head: ReturnType<NotesStore["headState"]>) => Promise<ReturnType<NotesStore["headState"]>>;
    readonly beforeRename?: () => Promise<void>;
    readonly onRename?: () => void;
}

async function withPage(text: string, run: (page: {
    store: NotesStore; id: string; note: NoteView; editor: EditorView; clock: Clock;
    reopen: () => Promise<{ note: NoteView; editor: EditorView }>;
    seedConflicts: () => void;
    seedManyConflicts: (count: number) => void;
    saveResults: () => readonly { updates: readonly NoteConflictUpdate[]; result: SaveNoteResult }[];
    conflictStates: () => readonly { state: string; folded_into: number | null }[];
}) => Promise<void>, delayChanges?: (result: ReturnType<NotesStore["changes"]>) => Promise<ReturnType<NotesStore["changes"]>>, delaySaveOrOptions?: ((result: ReturnType<NotesStore["save"]>) => Promise<ReturnType<NotesStore["save"]>>) | PageOptions): Promise<void> {
    const delaySave = typeof delaySaveOrOptions === "function" ? delaySaveOrOptions : undefined;
    const options = typeof delaySaveOrOptions === "object" ? delaySaveOrOptions : {};
    const restoreDOM = installDOM();
    const root = mkdtempSync(join(tmpdir(), "notes-page-live-"));
    let store: NotesStore | undefined;
    let note: NoteView | undefined;
    try {
        store = NotesStore.open(join(root, "notes.db"));
        const db = store;
        const created = db.create({ title: "Chart", text, author: "person" });
        const results: Array<{ updates: readonly NoteConflictUpdate[]; result: SaveNoteResult }> = [];
        options.beforeOpen?.(db, created.id);
        const api = {
            head: async (id: string) => {
                const result = db.headState(id);
                return options.delayHead ? options.delayHead(result) : result;
            },
            changes: async (id: string, from: number) => {
                const result = db.changes(id, from);
                return delayChanges ? delayChanges(result) : result;
            },
            save: async (id: string, baseRev: number, value: string, conflictUpdates?: readonly NoteConflictUpdate[], editor?: NoteSaveEditor) => {
                const result = db.save({ id, baseRev, text: value, author: "person", conflictUpdates, editor });
                results.push({ updates: conflictUpdates ?? [], result });
                return delaySave ? delaySave(result) : result;
            },
            saveLeaving: async (id: string, baseRev: number, leaving: LeavingSave, conflictUpdates: readonly NoteConflictUpdate[], editor: NoteSaveEditor) => {
                const result = db.save({ id, baseRev, ...leaving, author: "person", conflictUpdates, editor });
                results.push({ updates: conflictUpdates, result });
                return delaySave ? delaySave(result) : result;
            },
            conflicts: async (id: string, state: "open" | "resolved" = "open") => {
                const page = db.conflicts(id, { state });
                return { conflicts: page.conflicts, next_before: page.nextBefore };
            },
            resolve: async (conflict: number, choice: ConflictChoice, value?: string) => {
                try {
                    return db.resolve({ conflict, choice, text: value, author: "person" });
                } catch (error) {
                    if (error instanceof ConflictChangedError) throw new NotesApiError(error.message, error.code, error.currentText);
                    if (error instanceof ConflictUnanchoredError) throw new NotesApiError(error.message, error.code);
                    throw error;
                }
            },
            backlinks: async (id: string) => {
                const page = db.backlinks(id);
                return { backlinks: page.backlinks.map(link => ({ ...link, block_id: link.blockId, updated_at: link.updatedAt })), next_cursor: null };
            },
            resolveLink: async (target: string) => {
                const match = parseWikiTarget(target);
                if (!match) return { status: "missing" };
                const result = db.resolveLink(match.title, match.blockId);
                if (result.status === "unresolved") return { status: result.reason };
                if (result.status === "deleted") return { status: result.status, id: result.note.id, title: result.note.title, block_id: result.blockId, rev: result.rev };
                return { status: result.status, id: result.note.id, title: result.note.title, rev: result.note.headRev, block_id: result.blockId, paragraph: result.line, text: result.paragraph };
            },
            blockId: async (id: string, baseRev: number, paragraph: number) => {
                await options.beforeBlockId?.();
                const result = db.blockId({ id, baseRev, paragraph, author: "person" });
                return { block_id: result.blockId, rev: result.rev, patch: result.patch };
            },
            restoreBlock: async (id: string, blockId: string, baseRev?: number) => db.restoreBlock({ id, blockId, baseRev, author: "person" }),
            imageUrl: (id: string, path: string, version: number) => `https://example.test/image?${new URLSearchParams({ id, path, version: String(version) })}`,
            upload: async () => {
                if (options.upload) return options.upload();
                throw new Error("Unexpected upload");
            },
            rename: async (id: string, title: string) => {
                if (options.beforeRename) await options.beforeRename();
                db.rename(id, title);
                return {};
            },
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
        const clock = new Clock();
        note = new NoteView(api, created.id, { title: created.title, text, rev: created.headRev }, options.onRename ?? (() => {}), new FakeDesktop(), { pollTiming: clock, open: options.open });
        document.body.append(note.element);
        const editor = EditorView.findFromDOM(note.element.querySelector(".cm-editor")!);
        if (!editor) throw new Error("Editor not found");
        const reopen = async () => {
            note!.destroy();
            note!.element.remove();
            const disk = NotesStore.open(join(root, "notes.db"));
            try {
                const current = disk.read(created.id)!;
                const initialConflicts = disk.conflicts(created.id, { state: "open" }).conflicts.map(conflict => ({
                    conflict, placement: placeConflict(conflict, disk.revision(created.id, conflict.rev), current.text),
                }));
                note = new NoteView(api, created.id, { title: current.title, text: current.text, rev: current.headRev }, () => {}, new FakeDesktop(), { pollTiming: clock, initialConflicts });
                document.body.append(note.element);
                await settle();
                const reopenedEditor = EditorView.findFromDOM(note.element.querySelector(".cm-editor")!);
                if (!reopenedEditor) throw new Error("Editor not found");
                return { note, editor: reopenedEditor };
            } finally {
                disk.close();
            }
        };
        const seedConflicts = () => {
            const connection = new Database(join(root, "notes.db"));
            try {
                const insert = connection.query(`INSERT INTO conflicts
                    (doc, rev, at, kept, base, mine, suggested, author, state, created_at)
                    VALUES (?, 1, ?, ?, ?, ?, ?, 'person', 'open', 1)`);
                insert.run(created.id, 0, "first crow", "first crow", "first crow", "first crow");
                insert.run(created.id, 2, "second crow", "second crow", "second crow", "second crow");
            } finally { connection.close(); }
        };
        const seedManyConflicts = (count: number) => {
            const connection = new Database(join(root, "notes.db"));
            try {
                const insert = connection.query(`INSERT INTO conflicts
                    (doc, rev, at, kept, base, mine, suggested, author, state, created_at)
                    VALUES (?, 1, ?, ?, ?, ?, ?, 'person', 'open', 1)`);
                for (let index = 0; index < count; index++) {
                    const paragraph = `crow ${index}`;
                    insert.run(created.id, index * 2, paragraph, paragraph, paragraph, paragraph);
                }
            } finally { connection.close(); }
        };
        const conflictStates = () => {
            const connection = new Database(join(root, "notes.db"));
            try {
                return connection.query<{ state: string; folded_into: number | null }, [string]>(
                    "SELECT state, folded_into FROM conflicts WHERE doc = ? ORDER BY id",
                ).all(created.id);
            } finally { connection.close(); }
        };
        await run({ store: db, id: created.id, note, editor, clock, reopen, seedConflicts, seedManyConflicts, saveResults: () => results, conflictStates });
    } finally {
        note?.destroy();
        store?.close();
        rmSync(root, { recursive: true, force: true });
        restoreDOM();
    }
}

test("@core conflict status follows visible boxes and unfinished Edit text", async () => {
    await withPage("first crow\n\nsecond crow\n\nmap\n", async ({ note, reopen, seedConflicts }) => {
        expect(note.element.querySelector(".notes-status")?.textContent).toBe("Saved");
        seedConflicts();
        const opened = await reopen();
        const status = opened.note.element.querySelector(".notes-status")!;
        expect(status.textContent).toBe("Saved. 2 conflicts open.");
        const box = opened.note.element.querySelector<HTMLElement>(".notes-conflict-box")!;
        const actions = box.querySelector<HTMLElement>(".notes-conflict-actions")!;
        const edit = Array.from(actions.querySelectorAll("button")).find(button => button.textContent === "Edit")!;
        edit.click();
        expect(actions.hidden).toBe(true);
        edit.click();
        expect(box.querySelectorAll("textarea")).toHaveLength(1);
        const textarea = box.querySelector<HTMLTextAreaElement>("textarea")!;
        textarea.value = "unfinished";
        textarea.dispatchEvent(new window.Event("input", { bubbles: true }));
        expect(status.textContent).toBe("Unsaved");
        Array.from(box.querySelectorAll("button")).find(button => button.textContent === "Cancel")!.click();
        expect(box.querySelectorAll("textarea")).toHaveLength(0);
        expect(actions.hidden).toBe(false);
        expect(status.textContent).toBe("Saved. 2 conflicts open.");
        await clickChoice(opened.note, "Keep theirs");
        expect(status.textContent).toBe("Saved. 1 conflict open.");
        await clickChoice(opened.note, "Keep theirs");
        expect(status.textContent).toBe("Saved");
    });
});

for (const label of ["Keep theirs", "Use mine", "Use suggested", "Edit"] as const) {
    test(`@core choosing ${label} keeps a neighbouring conflict and page live`, async () => {
        const base = "first crow\n\nsecond crow\n\nmap\n";
        const head = "new first crow\n\nnew second crow\n\nmap\n";
        await withPage(base, async ({ store, id, note, editor, clock, reopen }) => {
            editor.dispatch({ changes: [
                { from: base.indexOf("crow"), to: base.indexOf("crow") + 4, insert: "pirate" },
                { from: base.lastIndexOf("crow"), to: base.lastIndexOf("crow") + 4, insert: "pirate" },
            ] });
            store.save({ id, baseRev: 1, text: head, author: "agent:deck" });
            await clock.tick();
            expect(await note.flush()).toBe(true);
            expect(note.element.querySelectorAll(".notes-conflict-box")).toHaveLength(2);
            const second = editor.state.doc.toString().indexOf("second pirate") + "second pirate".length;
            editor.dispatch({ changes: { from: second, insert: " crew" } });
            expect(await note.flush()).toBe(true);
            await clickChoice(note, label, "edited pirate\n\nextra line");
            expect(note.element.querySelectorAll(".notes-conflict-box")).toHaveLength(1);
            expect(note.element.textContent).toContain("second pirate crew");
            expect(note.element.querySelector(".notes-status")?.textContent).not.toContain("paused");
            const map = editor.state.doc.toString().indexOf("map");
            editor.dispatch({ changes: { from: map, to: map + 3, insert: "chart" } });
            expect(await note.flush()).toBe(true);
            expect(store.read(id)!.text).toContain("chart");
            expect(store.conflicts(id, { state: "open" }).conflicts[0]!.mine).toContain("second pirate crew");
            const after = store.read(id)!;
            store.save({ id, baseRev: after.headRev, text: after.text.replace("chart", "golden chart"), author: "agent:deck" });
            await clock.tick();
            expect(editor.state.doc.toString()).toContain("golden chart");
            expect(note.element.querySelector(".notes-status")?.textContent).not.toContain("paused");
            const reopened = await reopen();
            expect(reopened.editor.state.doc.toString()).toContain("golden chart");
            expect(reopened.note.element.textContent).toContain("second pirate crew");
        });
    });
}

for (const chosen of ["first", "second"] as const) {
    test(`@core resolving the ${chosen} conflict elsewhere preserves its neighbour`, async () => {
        const base = "first crow\n\nsecond crow\n\nmap\n";
        await withPage(base, async ({ store, id, note, editor, clock }) => {
            editor.dispatch({ changes: [
                { from: base.indexOf("crow"), to: base.indexOf("crow") + 4, insert: "pirate" },
                { from: base.lastIndexOf("crow"), to: base.lastIndexOf("crow") + 4, insert: "pirate" },
            ] });
            store.save({ id, baseRev: 1, text: base.replaceAll("crow", "raven"), author: "agent:deck" });
            await clock.tick();
            expect(await note.flush()).toBe(true);
            const rows = store.conflicts(id, { state: "open" }).conflicts;
            expect(rows).toHaveLength(2);
            const selected = rows.find(row => row.mine.includes(`${chosen} pirate`))!;
            store.resolve({ conflict: selected.id, choice: "theirs", author: "agent:deck" });
            await clock.tick();
            await settle();
            const other = chosen === "first" ? "second" : "first";
            expect(note.element.querySelectorAll(".notes-conflict-box")).toHaveLength(1);
            expect(note.element.textContent).toContain(`${other} pirate`);
            expect(editor.state.doc.toString()).toContain(`${chosen} raven`);
            expect(note.element.querySelector(".notes-status")?.textContent).not.toContain("paused");
            const map = editor.state.doc.toString().indexOf("map");
            editor.dispatch({ changes: { from: map, to: map + 3, insert: "chart" } });
            expect(await note.flush()).toBe(true);
            expect(store.conflicts(id, { state: "open" }).conflicts[0]!.mine).toContain(`${other} pirate`);
            expect(store.read(id)!.text).toContain("chart");
        });
    });
}

test("@core resolving an adjacent conflict elsewhere keeps the other draft live", async () => {
    const first = "first mine\n";
    const second = "second mine\n";
    await withPage(first + second, async ({ id, note, editor }) => {
        const internals = note as unknown as {
            conflicts: ConflictBuffer;
            rows: Map<number, { conflict: import("../../../extensions/notes/types.ts").NoteConflict; placement: { from: number; to: number; touched: boolean } }>;
            savedDrafts: Map<number, string>;
            removeResolvedConflict(id: number): boolean | null;
        };
        const conflict = (row: number, mine: string, kept: string) => ({
            id: row, doc: id, rev: 1, at: row - 1, base: mine, mine, kept,
            suggested: null, author: "person", state: "open" as const, createdAt: 1,
        });
        internals.conflicts.replace([
            { id: 1, from: 0, to: first.length, mine: first, kept: "first head\n", blockId: null },
            { id: 2, from: first.length, to: first.length + second.length, mine: second, kept: "second head\n", blockId: null },
        ]);
        internals.rows.set(1, { conflict: conflict(1, "first mine", "first head"), placement: { from: 0, to: first.length, touched: false } });
        internals.rows.set(2, { conflict: conflict(2, "second mine", "second head"), placement: { from: first.length, to: first.length + second.length, touched: false } });
        internals.savedDrafts.set(1, "first mine");
        internals.savedDrafts.set(2, "second mine");
        expect(internals.removeResolvedConflict(1)).toBe(false);
        expect(editor.state.doc.toString()).toBe("first head\nsecond mine\n");
        expect(internals.conflicts.isPaused()).toBe(false);
        expect(internals.conflicts.list(editor.state.doc.toString()).map(row => row.id)).toEqual([2]);
        expect(internals.conflicts.project(editor.state.doc.toString())).toBe("first head\nsecond head\n");
    });
});

test("@core undo after a conflict choice undoes typing without reopening the conflict", async () => {
    await withPage("crow\n\nmap\n", async ({ store, id, reopen }) => {
        store.save({ id, baseRev: 1, text: "raven\n\nmap\n", author: "agent:deck" });
        store.save({ id, baseRev: 1, text: "pirate\n\nmap\n", author: "person" });
        const { note, editor } = await reopen();
        const start = editor.state.doc.toString().indexOf("map");
        editor.dispatch({ changes: { from: start, to: start + 3, insert: "chart" } });
        expect(await note.flush()).toBe(true);
        await clickChoice(note, "Use mine");
        expect(editor.state.doc.toString()).toBe("pirate\n\nchart\n");
        expect(note.element.querySelectorAll(".notes-conflict-box")).toHaveLength(0);
        expect(undo(editor)).toBe(true);
        expect(editor.state.doc.toString()).toBe("pirate\n\nmap\n");
        expect(note.element.querySelectorAll(".notes-conflict-box")).toHaveLength(0);
        expect(await note.flush()).toBe(true);
        expect(store.read(id)!.text).toBe("pirate\n\nmap\n");
        expect(store.conflicts(id, { state: "open" }).conflicts).toHaveLength(0);
    });
});

for (const choice of ["Keep theirs", "Use mine"] as const) {
    test(`@core joined conflicts resolve with ${choice}`, async () => {
        const base = "first crow\n\nsecond crow\n";
        const theirs = "first raven\n\nsecond raven\n";
        await withPage(base, async ({ store, id, note, editor, clock }) => {
            editor.dispatch({ changes: [
                { from: 0, to: 10, insert: "first pirate" },
                { from: 12, to: 23, insert: "second pirate" },
            ] });
            store.save({ id, baseRev: 1, text: theirs, author: "agent:deck" });
            await clock.tick();
            expect(note.element.querySelectorAll(".notes-conflict-box")).toHaveLength(2);
            const current = editor.state.doc.toString();
            const separator = current.indexOf("\n\n");
            editor.dispatch({ changes: { from: separator, to: separator + 2, insert: " " } });
            const joined = editor.state.doc.toString();
            await settle();
            expect(note.element.querySelectorAll(".notes-conflict-box")).toHaveLength(1);
            expect(await note.flush()).toBe(true);
            expect(store.conflicts(id, { state: "open" }).conflicts).toHaveLength(1);
            expect(store.read(id)!.text).toBe(theirs);
            await clickChoice(note, choice);
            expect(note.element.querySelectorAll(".notes-conflict-box")).toHaveLength(0);
            expect(await note.flush()).toBe(true);
            const expected = choice === "Keep theirs" ? theirs : joined;
            expect(editor.state.doc.toString()).toBe(expected);
            expect(store.read(id)!.text).toBe(expected);
        });
    });
}

test("@core joining loaded conflict paragraphs saves without losing either draft", async () => {
    const base = "first crow\n\nsecond crow\n";
    await withPage(base, async ({ store, id, reopen, seedConflicts }) => {
        seedConflicts();
        const { note, editor } = await reopen();
        const before = store.conflicts(id, { state: "open" }).conflicts.map(row => row.mine);
        const separator = editor.state.doc.toString().indexOf("\n\n");
        editor.dispatch({ changes: { from: separator, to: separator + 2, insert: " joined " } });
        const text = "first crow joined second crow\n";
        expect(note.element.querySelector(".notes-status")?.textContent).not.toContain("Saving and live updates paused");
        expect(await note.flush()).toBe(true);
        expect(editor.state.doc.toString()).toBe(text);
        expect(store.read(id)!.text).toBe(text);
        expect(store.conflicts(id, { state: "open" }).conflicts.map(row => row.mine)).toEqual(before);
        await settle();
        expect(note.element.querySelectorAll(".notes-conflict-box")).toHaveLength(2);
        await clickChoice(note, "Use mine");
        expect(note.element.textContent).toContain("This paragraph has changed since the conflict was recorded.");
        expect(store.read(id)!.text).toBe(text);
        expect(store.conflicts(id, { state: "open" }).conflicts.map(row => row.mine)).toEqual(before);
    });
});

test("@core an edit spanning a conflict boundary pauses saves and keeps the draft", async () => {
    await withPage("Old\nNext\n", async ({ store, id, note, editor, clock }) => {
        editor.dispatch({ changes: { from: 0, to: 3, insert: "Mine" } });
        store.save({ id, baseRev: 1, text: "Theirs\nNext\n", author: "agent:deck" });
        await clock.tick();
        expect(note.element.querySelectorAll(".notes-conflict-box")).toHaveLength(1);
        editor.dispatch({ changes: { from: 2, to: 7, insert: "joined" } });
        const draft = editor.state.doc.toString();
        expect(note.element.querySelector(".notes-status")?.textContent).toContain("Saving and live updates paused");
        expect(await note.flush()).toBe(false);
        expect(editor.state.doc.toString()).toBe(draft);
        expect(store.read(id)!.text).toBe("Theirs\nNext\n");
        expect(store.head(id)).toBe(2);
    });
});

test("@core an edit beyond joined conflict boundaries pauses without saving the draft", async () => {
    const base = "Before\n\nA ^a\n\nB ^b\n\nAfter\n";
    const theirs = "Before\n\nheadA ^a\n\nheadB ^b\n\nAfter\n";
    await withPage(base, async ({ store, id, note, editor, clock }) => {
        editor.dispatch({ changes: [
            { from: base.indexOf("A ^a"), to: base.indexOf("A ^a") + 1, insert: "mineA" },
            { from: base.indexOf("B ^b"), to: base.indexOf("B ^b") + 1, insert: "mineB" },
        ] });
        store.save({ id, baseRev: 1, text: theirs, author: "agent:deck" });
        await clock.tick();
        expect(note.element.querySelectorAll(".notes-conflict-box")).toHaveLength(2);
        const current = editor.state.doc.toString();
        editor.dispatch({ changes: { from: 0, to: current.indexOf("After") + "After".length, insert: "entirely new" } });
        const draft = editor.state.doc.toString();
        expect(note.element.querySelector(".notes-status")?.textContent).toContain("Saving and live updates paused");
        expect(await note.flush()).toBe(false);
        expect(editor.state.doc.toString()).toBe(draft);
        expect(store.read(id)!.text).toBe(theirs);
        expect(store.head(id)).toBe(2);
    });
});

for (const choice of ["Keep theirs", "Use mine"] as const) {
    test(`@core repeated-paragraph conflicts resolve with ${choice}`, async () => {
        await withPage("same\nsame\nlast\n", async ({ store, id, note, editor, clock }) => {
            editor.dispatch({ changes: { from: 0, to: 4, insert: "mine" } });
            store.save({ id, baseRev: 1, text: "theirs\nsame\nlast\n", author: "agent:deck" });
            await clock.tick();
            expect(editor.state.doc.toString()).toBe("mine\nsame\nlast\n");
            expect(note.element.querySelector(".notes-status")?.textContent).not.toContain("Saving and live updates paused");
            expect(note.element.querySelectorAll(".notes-conflict-box")).toHaveLength(1);
            expect(await note.flush()).toBe(true);
            expect(store.conflicts(id, { state: "open" }).conflicts[0]!.mine).toBe("mine\nsame");
            expect(store.read(id)!.text).toBe("theirs\nsame\nlast\n");
            await clickChoice(note, choice);
            expect(await note.flush()).toBe(true);
            const expected = choice === "Keep theirs" ? "theirs\nsame\nlast\n" : "mine\nsame\nlast\n";
            expect(editor.state.doc.toString()).toBe(expected);
            expect(store.read(id)!.text).toBe(expected);
        });
    });
}

test("@core live conflict draft persists across close and reopen", async () => {
    await withPage("crow\n", async ({ store, id, note, editor, clock, reopen }) => {
        editor.dispatch({ changes: { from: 0, to: 4, insert: "pirate" } });
        store.save({ id, baseRev: 1, text: "raven\n", author: "agent:deck" });
        await clock.tick();
        expect(await note.flush()).toBe(true);
        expect(store.conflicts(id, { state: "open" }).conflicts[0]!.mine).toBe("pirate");
        expect(store.read(id)!.text).toBe("raven\n");
        const reopened = await reopen();
        expect(reopened.note.element.querySelectorAll(".notes-conflict-box")).toHaveLength(1);
        expect(reopened.note.element.querySelector(".notes-conflict-box")!.textContent).toContain("pirate");
    });
});

test("@core reopened conflicts without a kept author do not show the saver", async () => {
    await withPage("first crow\n\nsecond crow\n", async ({ store, id, reopen, seedConflicts }) => {
        seedConflicts();
        const stored = store.conflicts(id, { state: "open" }).conflicts;
        expect(stored.map(conflict => ({ author: conflict.author, keptAuthor: conflict.keptAuthor }))).toEqual([
            { author: "person", keptAuthor: null },
            { author: "person", keptAuthor: null },
        ]);
        const { note } = await reopen();
        const headers = Array.from(note.element.querySelectorAll(".notes-conflict-header"));
        expect(headers.map(header => header.textContent)).toEqual(["Conflict", "Conflict"]);
    });
});

test("@core typing in a live conflict persists its draft without changing head", async () => {
    await withPage("crow\n", async ({ store, id, note, editor, clock, reopen }) => {
        editor.dispatch({ changes: { from: 0, to: 4, insert: "pirate" } });
        store.save({ id, baseRev: 1, text: "raven\n", author: "agent:deck" });
        await clock.tick();
        editor.dispatch({ changes: { from: 6, insert: " captain" } });
        expect(await note.flush()).toBe(true);
        expect(store.conflicts(id, { state: "open" }).conflicts[0]!.mine).toBe("pirate captain");
        expect(store.read(id)!.text).toBe("raven\n");
        const reopened = await reopen();
        expect(reopened.note.element.querySelector(".notes-conflict-box")!.textContent).toContain("pirate captain");
    });
});

for (const action of ["resolved", "moved"] as const) {
    test(`@core a conflict ${action} elsewhere preserves its draft without blocking text or polling`, async () => {
        await withPage("crow\n\nmap\n", async ({ store, id, note, editor, clock, saveResults }) => {
            editor.dispatch({ changes: { from: 0, to: 4, insert: "pirate" } });
            store.save({ id, baseRev: 1, text: "raven\n\nmap\n", author: "agent:deck" });
            await clock.tick();
            expect(await note.flush()).toBe(true);
            const conflict = store.conflicts(id, { state: "open" }).conflicts[0]!;
            if (action === "resolved") {
                store.resolve({ conflict: conflict.id, choice: "edited", text: "captain raven", author: "agent:deck" });
            } else {
                store.save({ id, baseRev: store.head(id), text: "captain raven\n\nmap\n", author: "agent:deck" });
            }
            const draft = editor.state.doc.toString();
            const pirate = draft.indexOf("pirate");
            const map = draft.indexOf("map");
            editor.dispatch({ changes: [
                { from: pirate, to: pirate + "pirate".length, insert: "pirate captain" },
                { from: map, to: map + "map".length, insert: "chart" },
            ] });
            const flushed = await note.flush();
            expect({ flushed, status: note.element.querySelector(".notes-status")?.textContent }).toEqual({ flushed: true, status: "Saved. 1 conflict open." });
            const save = saveResults().find(item => item.updates.some(update => update.id === conflict.id && update.mine === "pirate captain"));
            expect(save).toBeDefined();
            if (action === "resolved") {
                expect(save!.result.rejected_conflict_updates).toContain(conflict.id);
                const open = store.conflicts(id, { state: "open" }).conflicts;
                expect(store.read(id)!.text.includes("pirate captain") || open.some(row => row.mine.includes("pirate captain"))).toBe(true);
            } else {
                expect(save!.result.rejected_conflict_updates ?? []).not.toContain(conflict.id);
                expect(store.read(id)!.text).toBe("captain raven\n\nchart\n");
                expect(store.conflicts(id, { state: "open" }).conflicts[0]!.mine).toBe("pirate captain");
                expect(note.element.querySelectorAll(".notes-conflict-box")).toHaveLength(1);
                expect(note.element.querySelector(".notes-conflict-box")!.textContent).toContain("pirate captain");
            }
            const remote = store.read(id)!.text.replace("chart", "golden chart");
            store.save({ id, baseRev: store.head(id), text: remote, author: "agent:deck" });
            await clock.tick();
            expect(editor.state.doc.toString()).toContain("golden chart");
            expect(editor.state.doc.toString().includes("pirate captain") || store.conflicts(id, { state: "open" }).conflicts.some(row => row.mine.includes("pirate captain"))).toBe(true);
            expect(note.element.querySelector(".notes-status")?.textContent).not.toContain("paused");
        });
    });
}

for (const mode of ["flush", "leave"] as const) {
    for (const location of ["same paragraph", "another paragraph"] as const) {
        test(`@core a rejected draft preserves ${location} typing during ${mode}`, async () => {
            let wait = false;
            let release: (() => void) | undefined;
            const gate = new Promise<void>(resolve => { release = resolve; });
            const tail = location === "another paragraph" ? "\nrope\n" : "";
            try {
                await withPage(`crow\n\nmap\n${tail}`, async ({ store, id, note, editor, clock, saveResults }) => {
                    editor.dispatch({ changes: { from: 0, to: 4, insert: "pirate" } });
                    store.save({ id, baseRev: 1, text: `raven\n\nmap\n${tail}`, author: "agent:deck" });
                    await clock.tick();
                    expect(await note.flush()).toBe(true);
                    const conflict = store.conflicts(id, { state: "open" }).conflicts[0]!;
                    store.resolve({ conflict: conflict.id, choice: "edited", text: "captain raven", author: "agent:deck" });
                    editor.dispatch({ changes: { from: 0, to: 6, insert: "pirate captain" } });
                    const map = editor.state.doc.toString().indexOf("map");
                    editor.dispatch({ changes: { from: map, to: map + 3, insert: "chart" } });
                    wait = true;
                    const saving = mode === "flush" ? note.flush() : (() => {
                        note.leave();
                        return (note as unknown as { saver: SaveLoop }).saver.waitForPending().then(() => true);
                    })();
                    await settle();
                    const target = location === "same paragraph" ? "chart" : "rope";
                    const end = editor.state.doc.toString().indexOf(target) + target.length;
                    editor.dispatch({ changes: { from: end, insert: " aboard" } });
                    wait = false;
                    release!();
                    expect(await saving).toBe(true);
                    if (mode === "leave") {
                        note.resume();
                        await settle();
                        expect(await note.flush()).toBe(true);
                    }
                    expect(saveResults().some(item => item.result.rejected_conflict_updates?.includes(conflict.id))).toBe(true);
                    const expected = location === "same paragraph"
                        ? "captain raven\n\nchart aboard\n"
                        : "captain raven\n\nchart\n\nrope aboard\n";
                    expect(store.read(id)!.text).toBe(expected);
                    const open = store.conflicts(id, { state: "open" }).conflicts;
                    expect(open).toHaveLength(1);
                    expect(open[0]!.mine).toBe("pirate captain");
                }, undefined, async result => { if (wait) await gate; return result; });
            } finally { release?.(); }
        });
    }
}

test("@core joined conflict groups larger than the per-save cap are sent in batches", async () => {
    const count = 55;
    const base = Array.from({ length: count }, (_, index) => `crow ${index}`).join("\n\n") + "\n";
    await withPage(base, async ({ store, id, note, editor, clock, saveResults }) => {
        editor.dispatch({ changes: Array.from({ length: count }, (_, index) => {
            const from = base.indexOf(`crow ${index}`);
            return { from, to: from + 4, insert: "pirate" };
        }) });
        store.save({ id, baseRev: 1, text: base.replaceAll("crow", "raven"), author: "agent:deck" });
        await clock.tick();
        expect(store.conflicts(id, { state: "open" }).conflicts).toHaveLength(count);
        const current = editor.state.doc.toString();
        editor.dispatch({ changes: { from: current.indexOf("\n\n"), to: current.lastIndexOf("\n\n") + 2, insert: " " } });
        expect(await note.flush()).toBe(true);
        const sent = saveResults().filter(item => item.updates.length > 0);
        expect(sent.map(item => item.updates.reduce((sum, update) => sum + 1 + (update.foldIds?.length ?? 0), 0))).toEqual([50, 6]);
        expect(sent.every(item => (item.result.rejected_conflict_updates ?? []).length === 0)).toBe(true);
        expect(sent[0]!.updates[0]).toMatchObject({ deferMine: true, mine: "" });
        expect(sent[1]!.updates[0]!.deferMine).toBeUndefined();
        expect(store.read(id)!.text).toBe(base.replaceAll("crow", "raven"));
        expect(store.conflicts(id, { state: "open" }).conflicts).toHaveLength(1);
        expect(note.element.querySelectorAll(".notes-conflict-box")).toHaveLength(1);
        expect(await note.flush()).toBe(true);
        expect(saveResults().filter(item => item.updates.length > 0)).toHaveLength(2);
    });
});

test("@core an oversized conflict draft does not block other text or polling", async () => {
    const size = 1024 * 1024 + 1;
    await withPage("crow\n\nmap\n", async ({ store, id, note, editor, clock }) => {
        editor.dispatch({ changes: { from: 0, to: 4, insert: "pirate" } });
        store.save({ id, baseRev: 1, text: "raven\n\nmap\n", author: "agent:deck" });
        await clock.tick();
        expect(await note.flush()).toBe(true);
        const conflict = store.conflicts(id, { state: "open" }).conflicts[0]!;
        const current = editor.state.doc.toString();
        editor.dispatch({ changes: [
            { from: 0, to: "pirate".length, insert: "x".repeat(size) },
            { from: current.indexOf("map"), to: current.indexOf("map") + 3, insert: "chart" },
        ] });
        expect(await note.flush()).toBe(false);
        expect(store.read(id)!.text).toBe("raven\n\nchart\n");
        expect(store.conflicts(id, { state: "open" }).conflicts[0]!.mine).toBe("pirate");
        expect(editor.state.doc.toString().startsWith("x".repeat(size))).toBe(true);
        expect(note.element.querySelector(".notes-status")?.textContent).toContain("Conflict draft exceeds 1 MiB");
        store.save({ id, baseRev: store.head(id), text: "raven\n\ngolden chart\n", author: "agent:deck" });
        await clock.tick();
        expect(editor.state.doc.toString()).toBe("x".repeat(size) + "\n\ngolden chart\n");
        expect(note.element.querySelector(".notes-status")?.textContent).toContain("Conflict draft exceeds 1 MiB");
        editor.dispatch({ changes: { from: 0, to: size, insert: "privateer" } });
        expect(await note.flush()).toBe(true);
        expect(store.conflicts(id, { state: "open" }).conflicts.find(item => item.id === conflict.id)!.mine).toBe("privateer");
        expect(store.read(id)!.text).toBe("raven\n\ngolden chart\n");
    });
});

test("@core an oversized conflict draft cannot resolve using an older saved draft", async () => {
    const original = "The crow found a chart.";
    const mine = "The pirate crow found a chart.";
    const theirs = "The raven found a chart.";
    const size = 1024 * 1024 + 1;
    await withPage(`${original}\n\nmap\n`, async ({ store, id, note, editor, clock }) => {
        editor.dispatch({ changes: { from: 0, to: original.length, insert: mine } });
        store.save({ id, baseRev: 1, text: `${theirs}\n\nmap\n`, author: "agent:deck" });
        await clock.tick();
        expect(await note.flush()).toBe(true);
        expect(store.conflicts(id, { state: "open" }).conflicts[0]!.suggested).not.toBeNull();
        editor.dispatch({ changes: { from: 0, to: mine.length, insert: "x".repeat(size) } });
        expect(await note.flush()).toBe(false);
        for (const choice of ["Use mine", "Use suggested", "Edit"]) {
            await clickChoice(note, choice, "edited");
            expect(store.conflicts(id, { state: "open" }).conflicts).toHaveLength(1);
            expect(store.conflicts(id, { state: "open" }).conflicts[0]!.mine).toBe(mine);
            expect(editor.state.doc.toString()).toBe("x".repeat(size) + "\n\nmap\n");
            expect(note.element.querySelector(".notes-status")?.textContent).toContain("Conflict draft exceeds 1 MiB");
        }
        await clickChoice(note, "Keep theirs");
        expect(store.conflicts(id, { state: "open" }).conflicts).toHaveLength(0);
        expect(store.read(id)!.text).toBe(`${theirs}\n\nmap\n`);
        expect(editor.state.doc.toString()).toBe(`${theirs}\n\nmap\n`);
    });
});

test("@core conflict drafts are batched within the per-save byte cap", async () => {
    const size = 530_000;
    await withPage("first crow\n\nsecond crow\n\nmap\n", async ({ store, id, note, editor, clock, saveResults }) => {
        editor.dispatch({ changes: [
            { from: 6, to: 10, insert: "pirate" },
            { from: 19, to: 23, insert: "pirate" },
        ] });
        store.save({ id, baseRev: 1, text: "first raven\n\nsecond raven\n\nmap\n", author: "agent:deck" });
        await clock.tick();
        const current = editor.state.doc.toString();
        editor.dispatch({ changes: [
            { from: 0, to: "first pirate".length, insert: "a".repeat(size) },
            { from: current.indexOf("second pirate"), to: current.indexOf("second pirate") + "second pirate".length, insert: "b".repeat(size) },
            { from: current.indexOf("map"), to: current.indexOf("map") + 3, insert: "chart" },
        ] });
        const ok = await note.flush();
        expect({ ok, status: note.element.querySelector(".notes-status")?.textContent }).toEqual({ ok: true, status: "Saved. 2 conflicts open." });
        const sent = saveResults().filter(item => item.updates.length > 0);
        expect(sent.map(item => item.updates.length)).toEqual([1, 1]);
        expect(sent.map(item => item.updates[0]!.mine.length)).toEqual([size, size]);
        expect(store.read(id)!.text).toBe("first raven\n\nsecond raven\n\nchart\n");
        expect(store.conflicts(id, { state: "open" }).conflicts.map(conflict => conflict.mine.length)).toEqual([size, size]);
    });
});

test("@core an intermediate fold preserves drafts if another client resolves it", async () => {
    const count = 55;
    const paragraphs = Array.from({ length: count }, (_, index) => `crow ${index}`);
    const base = paragraphs.join("\n\n") + "\n";
    let hold = false;
    let release: (() => void) | undefined;
    const gate = new Promise<void>(resolve => { release = resolve; });
    try {
        await withPage(base, async ({ store, id, note, editor, clock, saveResults }) => {
            editor.dispatch({ changes: Array.from({ length: count }, (_, index) => {
                const from = base.indexOf(`crow ${index}`);
                return { from, to: from + 4, insert: "pirate" };
            }) });
            store.save({ id, baseRev: 1, text: base.replaceAll("crow", "raven"), author: "agent:deck" });
            await clock.tick();
            expect(await note.flush()).toBe(true);
            const current = editor.state.doc.toString();
            editor.dispatch({ changes: { from: current.indexOf("\n\n"), to: current.lastIndexOf("\n\n") + 2, insert: " " } });
            hold = true;
            const saving = note.flush();
            await settle();
            const open = store.conflicts(id, { state: "open" }).conflicts;
            expect(open).toHaveLength(6);
            const partial = open.find(conflict => conflict.at === 0)!;
            expect(partial.mine).toBe(paragraphs.slice(0, 50).join("\n\n").replaceAll("crow", "pirate"));
            store.resolve({ conflict: partial.id, choice: "mine", author: "agent:deck" });
            expect(store.read(id)!.text).toBe([
                ...paragraphs.slice(0, 50).map(value => value.replace("crow", "pirate")),
                ...paragraphs.slice(50).map(value => value.replace("crow", "raven")),
            ].join("\n\n") + "\n");
            hold = false;
            release!();
            expect(await saving).toBe(true);
            const saved = store.read(id)!.text;
            const drafts = store.conflicts(id, { state: "open" }).conflicts.map(row => row.mine).join("\n");
            for (const paragraph of paragraphs.map(value => value.replace("crow", "pirate"))) {
                expect(editor.state.doc.toString().includes(paragraph) || saved.includes(paragraph) || drafts.includes(paragraph)).toBe(true);
            }
            expect(saveResults().some(item => item.updates.some(update => update.foldIds?.length === 49))).toBe(true);
        }, undefined, async result => { if (hold) await gate; return result; });
    } finally { release?.(); }
});

test("@core typing during a save with an open conflict does not create another conflict", async () => {
    let wait = false;
    let release: (() => void) | undefined;
    const gate = new Promise<void>(resolve => { release = resolve; });
    try {
        await withPage("crow\n\nmap\n", async ({ store, id, note, editor, clock }) => {
            editor.dispatch({ changes: { from: 0, to: 4, insert: "pirate" } });
            store.save({ id, baseRev: 1, text: "raven\n\nmap\n", author: "agent:deck" });
            await clock.tick();
            const start = editor.state.doc.toString().indexOf("map");
            editor.dispatch({ changes: { from: start, to: start + 3, insert: "chart" } });
            wait = true;
            const saving = note.flush();
            await settle();
            const end = editor.state.doc.toString().indexOf("chart") + 5;
            editor.dispatch({ changes: { from: end, insert: " aboard" } });
            wait = false;
            release!();
            expect(await saving).toBe(true);
            expect(store.read(id)!.text).toBe("raven\n\nchart aboard\n");
            expect(store.conflicts(id, { state: "open" }).conflicts).toHaveLength(1);
            expect(note.element.querySelectorAll(".notes-conflict-box")).toHaveLength(1);
        }, undefined, async result => { if (wait) await gate; return result; });
    } finally {
        release?.();
    }
});

for (const label of ["Keep theirs", "Use mine", "Use suggested", "Edit"] as const) {
    test(`@core joined persisted conflicts resolve after reload with ${label}`, async () => {
        const base = "first crow\n\nsecond crow\n";
        await withPage(base, async ({ store, id, note, editor, clock, reopen, conflictStates }) => {
            editor.dispatch({ changes: [
                { from: 6, to: 10, insert: "pirate" },
                { from: 19, to: 23, insert: "pirate" },
            ] });
            store.save({ id, baseRev: 1, text: "new first crow\n\nnew second crow\n", author: "agent:deck" });
            await clock.tick();
            expect(note.element.querySelectorAll(".notes-conflict-box")).toHaveLength(2);
            const separator = editor.state.doc.toString().indexOf("\n\n");
            editor.dispatch({ changes: { from: separator, to: separator + 2, insert: " " } });
            expect(await note.flush()).toBe(true);
            const rows = store.conflicts(id, { state: "open" }).conflicts;
            expect(rows).toHaveLength(1);
            expect(rows[0]!.suggested).not.toBeNull();
            const reopened = await reopen();
            expect(reopened.note.element.querySelectorAll(".notes-conflict-box")).toHaveLength(1);
            await clickChoice(reopened.note, label, "edited pirate");
            expect(store.conflicts(id, { state: "open" }).conflicts).toHaveLength(0);
            expect(store.conflicts(id, { state: "resolved" }).conflicts).toHaveLength(1);
            const state = { "Keep theirs": "theirs", "Use mine": "mine", "Use suggested": "suggested", "Edit": "edited" }[label];
            expect(conflictStates()).toEqual([
                { state, folded_into: null },
                { state, folded_into: rows[0]!.id },
            ]);
            expect(reopened.note.element.querySelectorAll(".notes-conflict-box")).toHaveLength(0);
            const again = await reopen();
            expect(again.note.element.querySelectorAll(".notes-conflict-box")).toHaveLength(0);
        });
    });
}

test("@core changed paragraph refusal stays in the box and Keep theirs closes it", async () => {
    await withPage("crow\n", async ({ store, id, note, editor, clock, reopen }) => {
        editor.dispatch({ changes: { from: 0, to: 4, insert: "pirate" } });
        store.save({ id, baseRev: 1, text: "raven\n", author: "agent:deck" });
        await clock.tick();
        expect(await note.flush()).toBe(true);
        store.save({ id, baseRev: store.head(id), text: "captain raven\n", author: "agent:deck" });
        await clickChoice(note, "Use mine");
        const box = note.element.querySelector(".notes-conflict-box")!;
        expect(box.querySelector(".notes-conflict-refusal")?.textContent).toContain("changed");
        expect(box.textContent).toContain("captain raven");
        expect(store.conflicts(id, { state: "open" }).conflicts).toHaveLength(1);
        await clickChoice(note, "Keep theirs");
        expect(store.conflicts(id, { state: "open" }).conflicts).toHaveLength(0);
        expect(store.read(id)!.text).toBe("captain raven\n");
        const reopened = await reopen();
        expect(reopened.note.element.querySelectorAll(".notes-conflict-box")).toHaveLength(0);
    });
});

test("@core a hidden Notes pane stops polling until it is shown", async () => {
    const original = Object.getOwnPropertyDescriptor(globalThis, "IntersectionObserver");
    let observer: TestObserver | undefined;
    class TestObserver {
        target: Element | undefined;
        disconnected = false;
        constructor(private readonly callback: IntersectionObserverCallback) { observer = this; }
        observe(target: Element): void { this.target = target; }
        disconnect(): void { this.disconnected = true; }
        show(visible: boolean): void {
            this.callback([{ target: this.target!, isIntersecting: visible } as IntersectionObserverEntry], this as unknown as IntersectionObserver);
        }
    }
    Object.defineProperty(globalThis, "IntersectionObserver", { configurable: true, value: TestObserver });
    try {
        await withPage("crow\n", async ({ store, id, editor, clock }) => {
            expect(observer!.target).toBe(document.documentElement);
            let geometryVisible = true;
            document.documentElement.getBoundingClientRect = () => ({
                width: geometryVisible ? 800 : 0,
                height: geometryVisible ? 600 : 0,
            }) as DOMRect;
            let heads = 0;
            const head = store.headState.bind(store);
            store.headState = (noteId) => { heads++; return head(noteId); };
            observer!.show(true);
            geometryVisible = false;
            store.save({ id, baseRev: 1, text: "raven\n", author: "agent:deck" });
            await clock.tick();
            expect(heads).toBe(0);
            expect(editor.state.doc.toString()).toBe("crow\n");
            geometryVisible = true;
            observer!.show(false);
            observer!.show(true);
            await clock.tick();
            expect(heads).toBe(1);
            expect(editor.state.doc.toString()).toBe("raven\n");
            observer!.show(false);
            await clock.tick();
            expect(heads).toBe(1);
            observer!.show(true);
            await clock.tick();
            expect(heads).toBe(2);
        });
        expect(observer!.disconnected).toBe(true);
    } finally {
        if (original === undefined) delete (globalThis as { IntersectionObserver?: unknown }).IntersectionObserver;
        else Object.defineProperty(globalThis, "IntersectionObserver", original);
    }
});

test("upload refusal appears through the existing page error path", async () => {
    await withPage("crow\n", async ({ note, editor }) => {
        const input = note.element.querySelector<HTMLInputElement>('.notes-upload-tools input[type="file"]')!;
        Object.defineProperty(input, "files", { configurable: true, value: [new File(["new chart"], "chart.md")] });
        input.dispatchEvent(new Event("change"));
        await settle();
        expect(note.element.querySelector(".notes-status")?.textContent)
            .toBe("Upload failed: Resolve open conflicts before uploading into this note.");
        expect(editor.state.doc.toString()).toBe("crow\n");
    }, undefined, { upload: async () => { throw new Error(UPLOAD_OPEN_CONFLICTS_ERROR); } });
});

test("@core a conflict save does not repeat an acknowledged insertion", async () => {
    const base = Array.from({ length: 5 }, (_, index) => `Para${index} the crow keeps watch number ${index}.`).join("\n\n") + "\n";
    const sent = base.replace("number 0", "numbzer 0").replace("Para4", " b13z \n\nPara4");
    const remote = base.replace("keeps watch number 0", "kee\n\nps watch number 0")
        .replace("Para4 the crow", "Para4 the cr\n\now");
    let arrived!: () => void;
    let release!: () => void;
    const firstArrived = new Promise<void>(resolve => { arrived = resolve; });
    const firstRelease = new Promise<void>(resolve => { release = resolve; });
    let count = 0;
    await withPage(base, async ({ store, id, note, editor }) => {
        store.save({ id, baseRev: 1, text: remote, author: "agent:deck" });
        editor.dispatch({ changes: { from: 0, to: base.length, insert: sent } });
        const saving = note.flush();
        await firstArrived;
        editor.dispatch({ changes: { from: sent.indexOf("the crow"), insert: "\n\n" } });
        release();
        expect(await saving).toBe(true);
        expect(await note.flush()).toBe(true);
        expect(store.conflicts(id, { state: "open" }).conflicts).toHaveLength(1);
        expect(store.read(id)!.text.split("b13z")).toHaveLength(2);
        expect(editor.state.doc.toString().split("b13z")).toHaveLength(2);
    }, undefined, async result => {
        if (++count === 1) {
            arrived();
            await firstRelease;
        }
        return result;
    });
});

test("@core typing during a conflict save does not create a false conflict", async () => {
    const base = "first crow\n\nmap of coast\n\nmiddle crow\n\nlast crow\n";
    const sent = base.replace("first crow", "first mine").replace("last crow", " b17zlast crow");
    const remote = base.replace("first crow", "first theirs").replace("map of coast", "map of sea");
    let arrived!: () => void;
    let release!: () => void;
    const firstArrived = new Promise<void>(resolve => { arrived = resolve; });
    const firstRelease = new Promise<void>(resolve => { release = resolve; });
    let count = 0;
    await withPage(base, async ({ store, id, note, editor }) => {
        store.save({ id, baseRev: 1, text: remote, author: "agent:deck" });
        editor.dispatch({ changes: { from: 0, to: base.length, insert: sent } });
        const saving = note.flush();
        await firstArrived;
        editor.dispatch({ changes: { from: sent.indexOf("b17zlast") + 4, insert: " " } });
        release();
        expect(await saving).toBe(true);
        expect(await note.flush()).toBe(true);
        expect(store.conflicts(id, { state: "open" }).conflicts).toHaveLength(1);
        expect(store.read(id)!.text).toContain(" b17z last crow");
        expect(editor.state.doc.toString()).toContain(" b17z last crow");
        expect(note.element.querySelector(".notes-status")?.textContent).not.toContain("paused");
    }, undefined, async result => {
        if (++count === 1) {
            arrived();
            await firstRelease;
        }
        return result;
    });
});

test("@core repeated words remain repeated after a conflict save", async () => {
    const base = Array.from({ length: 5 }, (_, index) => `Para${index} the crow keeps watch number ${index}.`).join("\n\n") + "\n";
    const sent = base.replace("number 0", "numbzer 0").replace("Para4", " b13z b13z \n\nPara4");
    const remote = base.replace("keeps watch number 0", "kee\n\nps watch number 0")
        .replace("Para4 the crow", "Para4 the cr\n\now");
    await withPage(base, async ({ store, id, note, editor }) => {
        store.save({ id, baseRev: 1, text: remote, author: "agent:deck" });
        editor.dispatch({ changes: { from: 0, to: base.length, insert: sent } });
        expect(await note.flush()).toBe(true);
        expect(store.conflicts(id, { state: "open" }).conflicts).toHaveLength(1);
        expect(store.read(id)!.text.split("b13z")).toHaveLength(3);
        expect(editor.state.doc.toString().split("b13z")).toHaveLength(3);
    });
});

test("@core a conflict save preserves an existing draft edited in flight", async () => {
    const base = "first crow\n\nmap of coast\n\nmiddle crow\n\nlast crow\n";
    let arrived!: () => void;
    let release!: () => void;
    const secondArrived = new Promise<void>(resolve => { arrived = resolve; });
    const secondRelease = new Promise<void>(resolve => { release = resolve; });
    let count = 0;
    await withPage(base, async ({ store, id, note, editor, clock }) => {
        editor.dispatch({ changes: { from: 0, to: 10, insert: "first mine" } });
        store.save({ id, baseRev: 1, text: base.replace("first crow", "first theirs"), author: "agent:deck" });
        await clock.tick();
        expect(await note.flush()).toBe(true);
        const head = store.read(id)!;
        store.save({ id, baseRev: store.head(id), text: head.text.replace("last crow", "last theirs"), author: "agent:deck" });
        const last = editor.state.doc.toString().indexOf("last crow");
        editor.dispatch({ changes: { from: last, to: last + 9, insert: "last mine" } });
        const saving = note.flush();
        await secondArrived;
        editor.dispatch({ changes: { from: "first mine".length, insert: " more" } });
        release();
        expect(await saving).toBe(true);
        expect(await note.flush()).toBe(true);
        const conflicts = store.conflicts(id, { state: "open" }).conflicts;
        expect(conflicts).toHaveLength(2);
        expect(conflicts.map(conflict => conflict.mine).sort()).toEqual(["first mine more", "last mine"]);
        expect(editor.state.doc.toString()).toContain("first mine more");
        expect(editor.state.doc.toString()).toContain("last mine");
        expect(note.element.querySelector(".notes-status")?.textContent).not.toContain("paused");
    }, undefined, async result => {
        if (++count === 2) {
            arrived();
            await secondRelease;
        }
        return result;
    });
});

for (const example of [
    { name: "first paragraph", base: "old\n\nend\n", mine: "mine\n\nend\n", theirs: "theirs\n\nend\n" },
    { name: "empty first paragraph", base: "old\n\nend\n", mine: "\n\nend\n", theirs: "theirs\n\nend\n" },
    { name: "multiline", base: "old\n\nend\n", mine: "mine\n\nextra\n\nend\n", theirs: "theirs\n\nend\n" },
    { name: "trailing blank lines", base: "old\n\nend\n", mine: "mine\n\n\n\nend\n", theirs: "theirs\n\nend\n" },
    { name: "last paragraph without newline", base: "start\n\nold", mine: "start\n\nmine", theirs: "start\n\ntheirs" },
    { name: "empty last paragraph", base: "start\n\nold", mine: "start\n\n", theirs: "start\n\ntheirs", saved: "start\n" },
    { name: "CRLF first paragraph", base: "old\r\n\r\nend\r\n", mine: "mine\r\n\r\nend\r\n", theirs: "theirs\r\n\r\nend\r\n" },
    { name: "CRLF last paragraph", base: "start\r\n\r\nold\r\n", mine: "start\r\n\r\nmine\r\n", theirs: "start\r\n\r\ntheirs\r\n" },
]) {
    test(`@core a saved conflict restores its ${example.name} draft`, async () => {
        await withPage(example.base, async ({ store, id, note, editor }) => {
            store.save({ id, baseRev: 1, text: example.theirs, author: "agent:deck" });
            const editorMine = example.mine.replace(/\r\n/g, "\n");
            editor.dispatch({ changes: { from: 0, to: editor.state.doc.length, insert: example.mine } });
            expect(await note.flush()).toBe(true);
            expect(store.conflicts(id, { state: "open" }).conflicts).toHaveLength(1);
            expect(editor.state.doc.toString()).toBe(editorMine);
            await clickChoice(note, "Use mine");
            expect(store.read(id)!.text).toBe(example.saved ?? example.mine);
            expect(note.element.querySelector(".notes-status")?.textContent).not.toContain("paused");
        });
    });
}

test("@core a saved conflict recovers from a boundary mapping pause", async () => {
    const base = "before\n\nold\n\nafter\n";
    await withPage(base, async ({ store, id, note, editor, clock }) => {
        const start = base.indexOf("old");
        editor.dispatch({ changes: { from: start, to: start + 3, insert: "mine" } });
        store.save({ id, baseRev: 1, text: base.replace("old", "theirs"), author: "agent:deck" });
        await clock.tick();
        expect(await note.flush()).toBe(true);
        const text = editor.state.doc.toString();
        const end = text.indexOf("after");
        editor.dispatch({ changes: { from: 0, to: end, insert: text.slice(0, end) } });
        await settle();
        expect(note.element.querySelector(".notes-status")?.textContent).toBe("Saved. 1 conflict open.");
        expect(editor.state.doc.toString()).toBe(base.replace("old", "theirs"));
        expect(note.element.querySelector(".notes-conflict-box")?.textContent).toContain("mine");
        const after = editor.state.doc.toString().indexOf("after");
        editor.dispatch({ changes: { from: after + 5, insert: " sails" } });
        expect(await note.flush()).toBe(true);
        expect(store.read(id)!.text).toContain("after sails");
        expect(store.conflicts(id, { state: "open" }).conflicts[0]!.mine).toBe("mine");
    });
});

test("@core a stored page recovers from an untracked error on resume", async () => {
    await withPage("crow\n", async ({ store, id, note, editor }) => {
        note.leave();
        store.save({ id, baseRev: 1, text: "raven\n", author: "agent:deck" });
        const conflicts = (note as unknown as { conflicts: ConflictBuffer }).conflicts;
        const project = conflicts.project.bind(conflicts);
        let fail = true;
        conflicts.project = (...args) => {
            if (fail) { fail = false; throw new UntrackedConflictError(); }
            return project(...args);
        };
        note.resume();
        await settle();
        expect(editor.state.doc.toString()).toBe("raven\n");
        expect(note.element.querySelector(".notes-status")?.textContent).toBe("Saved");
        editor.dispatch({ changes: { from: 5, insert: " sails" } });
        expect(await note.flush()).toBe(true);
        expect(store.read(id)!.text).toBe("raven sails\n");
    });
});

test("@core a stored page recovers from a failed resume mapping", async () => {
    await withPage("crow\n", async ({ store, id, note, editor }) => {
        note.leave();
        store.save({ id, baseRev: 1, text: "raven\n", author: "agent:deck" });
        const conflicts = (note as unknown as { conflicts: ConflictBuffer }).conflicts;
        const prepare = conflicts.prepare.bind(conflicts);
        let fail = true;
        conflicts.prepare = (...args) => {
            if (fail) { fail = false; throw new UntrackedConflictError(); }
            return prepare(...args);
        };
        note.resume();
        await settle();
        expect(editor.state.doc.toString()).toBe("raven\n");
        expect(note.element.querySelector(".notes-status")?.textContent).toBe("Saved");
    });
});

test("@core a stored page recovers from a failed poll mapping without pausing", async () => {
    await withPage("crow\n", async ({ store, id, note, editor, clock }) => {
        const conflicts = (note as unknown as { conflicts: ConflictBuffer }).conflicts;
        const prepare = conflicts.prepare.bind(conflicts);
        let fail = true;
        conflicts.prepare = (...args) => {
            if (fail) { fail = false; throw new UntrackedConflictError(); }
            return prepare(...args);
        };
        store.save({ id, baseRev: 1, text: "raven\n", author: "agent:deck" });
        await clock.tick();
        await settle();
        expect(editor.state.doc.toString()).toBe("raven\n");
        expect(note.element.querySelector(".notes-status")?.textContent).toBe("Saved");
        editor.dispatch({ changes: { from: 5, insert: " sails" } });
        expect(await note.flush()).toBe(true);
        expect(store.read(id)!.text).toBe("raven sails\n");
    });
});

test("@core an untracked polling error reloads a stored page without pausing", async () => {
    await withPage("crow\n", async ({ store, id, note, editor, clock }) => {
        const conflicts = (note as unknown as { conflicts: ConflictBuffer }).conflicts;
        const project = conflicts.project.bind(conflicts);
        let fail = true;
        conflicts.project = (...args) => {
            if (fail) { fail = false; throw new UntrackedConflictError(); }
            return project(...args);
        };
        store.save({ id, baseRev: 1, text: "raven\n", author: "agent:deck" });
        await clock.tick();
        await settle();
        expect(editor.state.doc.toString()).toBe("raven\n");
        expect(note.element.querySelector(".notes-status")?.textContent).not.toContain("paused");
        editor.dispatch({ changes: { from: 5, insert: " sails" } });
        expect(await note.flush()).toBe(true);
        expect(store.read(id)!.text).toBe("raven sails\n");
    });
});

test("@core an acknowledged conflict save recovers its durable body and draft", async () => {
    await withPage("crow\n", async ({ store, id, note, editor }) => {
        failNextSaveMapping(note);
        editor.dispatch({ changes: { from: 0, to: 4, insert: "pirate" } });
        store.save({ id, baseRev: 1, text: "raven\n", author: "agent:deck" });
        expect(await note.flush()).toBe(true);
        await settle();
        expect(editor.state.doc.toString()).toBe("raven\n");
        expect(note.element.querySelector(".notes-conflict-box")?.textContent).toContain("pirate");
        expect(store.conflicts(id, { state: "open" }).conflicts.map(row => row.mine)).toEqual(["pirate"]);
        expect(note.element.querySelector(".notes-status")?.textContent).toBe("Saved. 1 conflict open.");
    });
});

test("@core words typed while a recovery reads the head stay in the paused draft", async () => {
    let hold = false;
    let started = false;
    let release!: () => void;
    const gate = new Promise<void>(resolve => { release = resolve; });
    try {
        await withPage("crow\n\nmap\n", async ({ store, id, note, editor }) => {
            failNextSaveMapping(note);
            editor.dispatch({ changes: { from: 0, to: 4, insert: "pirate" } });
            store.save({ id, baseRev: 1, text: "raven\n\nmap\n", author: "agent:deck" });
            hold = true;
            const saving = note.flush();
            await settle();
            expect(started).toBe(true);
            const end = editor.state.doc.toString().indexOf("map") + 3;
            editor.dispatch({ changes: { from: end, insert: " aboard" } });
            hold = false;
            release();
            expect(await saving).toBe(false);
            expect(editor.state.doc.toString()).toContain("map aboard");
            expect(note.element.querySelector(".notes-status")?.textContent).toContain("Saving and live updates paused");
            expect(store.conflicts(id, { state: "open" }).conflicts[0]!.mine).toBe("pirate");
        }, undefined, { delayHead: async head => { if (hold) { started = true; await gate; } return head; } });
    } finally { release(); }
});

test("@core recovery preserves an unsaved Edit textarea in another conflict", async () => {
    const base = "first crow\n\nsecond crow\n\nmap\n";
    await withPage(base, async ({ store, id, note, editor, clock }) => {
        editor.dispatch({ changes: [
            { from: base.indexOf("crow"), to: base.indexOf("crow") + 4, insert: "pirate" },
            { from: base.lastIndexOf("crow"), to: base.lastIndexOf("crow") + 4, insert: "pirate" },
        ] });
        store.save({ id, baseRev: 1, text: "first raven\n\nsecond raven\n\nmap\n", author: "agent:deck" });
        await clock.tick();
        expect(await note.flush()).toBe(true);
        const boxes = note.element.querySelectorAll<HTMLElement>(".notes-conflict-box");
        expect(boxes).toHaveLength(2);
        const edit = Array.from(boxes[1]!.querySelectorAll<HTMLButtonElement>("button")).find(button => button.textContent === "Edit")!;
        edit.click();
        const textarea = boxes[1]!.querySelector<HTMLTextAreaElement>("textarea")!;
        textarea.value = "unfinished pirate crew";
        textarea.dispatchEvent(new window.Event("input", { bubbles: true }));
        const conflicts = (note as unknown as { conflicts: ConflictBuffer }).conflicts;
        const prepare = conflicts.prepare.bind(conflicts);
        let fail = true;
        conflicts.prepare = (...args) => {
            if (fail) { fail = false; throw new UntrackedConflictError(); }
            return prepare(...args);
        };
        const head = store.read(id)!;
        store.save({ id, baseRev: head.headRev, text: head.text.replace("map", "chart"), author: "agent:deck" });
        await clock.tick();
        await settle();
        expect(note.element.querySelector<HTMLTextAreaElement>("textarea")?.value).toBe("unfinished pirate crew");
        expect(note.element.querySelector(".notes-status")?.textContent).toContain("Saving and live updates paused");
    });
});

test("@core recovery does not reveal an unknown conflict from another page", async () => {
    const base = "first crow\n\nsecond crow\n\nmap\n";
    await withPage(base, async ({ store, id, note, editor, clock }) => {
        editor.dispatch({ changes: { from: base.indexOf("crow"), to: base.indexOf("crow") + 4, insert: "pirate" } });
        store.save({ id, baseRev: 1, text: base.replace("first crow", "first raven"), author: "agent:deck" });
        await clock.tick();
        expect(await note.flush()).toBe(true);
        expect(note.element.querySelectorAll(".notes-conflict-box")).toHaveLength(1);
        const before = store.read(id)!;
        store.save({ id, baseRev: before.headRev, text: before.text.replace("second crow", "second raven"), author: "agent:deck" });
        store.save({ id, baseRev: before.headRev, text: before.text.replace("second crow", "second outsider"), author: "agent:other" });
        expect(store.conflicts(id, { state: "open" }).conflicts).toHaveLength(2);
        const conflicts = (note as unknown as { conflicts: ConflictBuffer }).conflicts;
        const prepare = conflicts.prepare.bind(conflicts);
        let fail = true;
        conflicts.prepare = (...args) => {
            if (fail) { fail = false; throw new UntrackedConflictError(); }
            return prepare(...args);
        };
        await clock.tick();
        await settle();
        expect(note.element.querySelectorAll(".notes-conflict-box")).toHaveLength(1);
        expect(note.element.textContent).not.toContain("second outsider");
        expect(note.element.querySelector(".notes-status")?.textContent).toBe("Saved. 1 conflict open.");
        expect(editor.state.doc.toString()).toContain("second raven");
    });
});

test("@core a remote rename updates the open title without renaming it back on body save", async () => {
    let listRefreshes = 0;
    await withPage("crow\n", async ({ store, id, note, editor, clock }) => {
        const title = note.element.querySelector<HTMLInputElement>(".notes-title")!;
        title.focus();
        store.rename(id, "Remote chart");
        await clock.tick();
        expect(title.value).toBe("Remote chart");
        expect(listRefreshes).toBe(1);
        editor.dispatch({ changes: { from: 4, insert: " sails" } });
        expect(await note.flush()).toBe(true);
        note.leave();
        await settle();
        expect(store.read(id)?.title).toBe("Remote chart");
        expect(store.read(id)?.text).toBe("crow sails\n");
    }, undefined, { onRename: () => { listRefreshes++; } });
});

test("@core a remote rename preserves a focused draft and Escape restores the latest title", async () => {
    await withPage("crow\n", async ({ store, id, note, editor, clock }) => {
        const title = note.element.querySelector<HTMLInputElement>(".notes-title")!;
        title.focus();
        title.value = "My chart";
        store.rename(id, "Remote chart");
        await clock.tick();
        expect(title.value).toBe("My chart");
        title.dispatchEvent(new window.KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
        await settle();
        expect(title.value).toBe("Remote chart");
        expect(store.read(id)?.title).toBe("Remote chart");
        expect(editor.state.selection.main.head).toBe(0);
        expect(document.activeElement).toBe(editor.contentDOM);
        title.focus();
        title.value = "My chart";
        title.dispatchEvent(new window.KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
        await settle();
        expect(store.read(id)?.title).toBe("My chart");
        expect(editor.state.selection.main.head).toBe(0);
        expect(document.activeElement).toBe(editor.contentDOM);
    });
});

test("@core a remote rename preserves a focused title with trailing spaces", async () => {
    await withPage("crow\n", async ({ store, id, note, clock }) => {
        const title = note.element.querySelector<HTMLInputElement>(".notes-title")!;
        title.focus();
        title.value = "Chart ";
        store.rename(id, "Remote chart");
        await clock.tick();
        expect(title.value).toBe("Chart ");
        title.dispatchEvent(new window.KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
        await settle();
        expect(title.value).toBe("Remote chart");
    });
});

test("@core a head reply sent before this page renames cannot restore the old title", async () => {
    let release!: () => void;
    let held = true;
    const gate = new Promise<void>(resolve => { release = resolve; });
    try {
        await withPage("crow\n", async ({ store, id, note, clock }) => {
            await clock.tick();
            const title = note.element.querySelector<HTMLInputElement>(".notes-title")!;
            title.focus();
            title.value = "New chart";
            title.dispatchEvent(new window.KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
            await settle();
            expect(store.read(id)?.title).toBe("New chart");
            held = false;
            release();
            await settle();
            expect(title.value).toBe("New chart");
            note.leave();
            await settle();
            expect(store.read(id)?.title).toBe("New chart");
        }, undefined, { delayHead: async head => { if (held) await gate; return head; } });
    } finally { release(); }
});

for (const fails of [false, true]) {
    test(`@core a head sent during a ${fails ? "failed" : "successful"} rename cannot overwrite the title`, async () => {
        let releaseRename!: () => void;
        let releaseHead!: () => void;
        let renameStarted = false;
        let headStarted = false;
        const renameGate = new Promise<void>(resolve => { releaseRename = resolve; });
        const headGate = new Promise<void>(resolve => { releaseHead = resolve; });
        try {
            await withPage("crow\n", async ({ store, id, note, clock }) => {
                store.rename(id, "Remote chart");
                const title = note.element.querySelector<HTMLInputElement>(".notes-title")!;
                title.focus();
                title.value = "  My chart  ";
                title.dispatchEvent(new window.Event("input", { bubbles: true }));
                title.dispatchEvent(new window.KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
                await settle();
                expect(renameStarted).toBe(true);
                await clock.tick();
                expect(headStarted).toBe(true);
                releaseRename();
                await settle();
                expect(store.read(id)?.title).toBe(fails ? "Remote chart" : "My chart");
                if (fails) expect(note.element.querySelector(".notes-status")?.textContent).toContain("Could not rename");
                releaseHead();
                await settle();
                expect(title.value).toBe(fails ? "  My chart  " : "My chart");
            }, undefined, {
                beforeRename: async () => { renameStarted = true; await renameGate; if (fails) throw new Error("Rename failed"); },
                delayHead: async head => { headStarted = true; await headGate; return head; },
            });
        } finally { releaseRename(); releaseHead(); }
    });
}

test("@core a head sent during a failed leaving rename cannot overwrite the title", async () => {
    let releaseRename!: () => void;
    let releaseHead!: () => void;
    let renameStarted = false;
    let headStarted = false;
    const renameGate = new Promise<void>(resolve => { releaseRename = resolve; });
    const headGate = new Promise<void>(resolve => { releaseHead = resolve; });
    try {
        await withPage("crow\n", async ({ store, id, note, clock }) => {
            store.rename(id, "Remote chart");
            const title = note.element.querySelector<HTMLInputElement>(".notes-title")!;
            title.value = "My chart";
            note.leave();
            await settle();
            expect(renameStarted).toBe(true);
            note.resume();
            await clock.tick();
            expect(headStarted).toBe(true);
            releaseRename();
            await settle();
            releaseHead();
            await settle();
            expect(title.value).toBe("My chart");
            expect(store.read(id)?.title).toBe("Remote chart");
        }, undefined, {
            beforeRename: async () => { renameStarted = true; await renameGate; throw new Error("Rename failed"); },
            delayHead: async head => { headStarted = true; await headGate; return head; },
        });
    } finally { releaseRename(); releaseHead(); }
});

test("live polling refreshes image links when only the image changes", async () => {
    const text = "Chart\n\n![map](map.png)\n";
    await withPage(text, async ({ store, id, note, clock }) => {
        const before = note.element.querySelector<HTMLImageElement>(".notes-image img");
        expect(before?.src).toContain("version=0");
        const item = { id: "img_map", hash: "map-hash", mime: "image/png", size: 1 };
        const result = store.saveWithImages(
            { id, baseRev: 1, text, author: "person" },
            [{ path: "map.png", item: item.id }],
            "chart.md",
            [item],
        );
        expect(result.rev).toBe(1);
        expect(store.headState(id)).toEqual({ rev: 1, title: "Chart", image_version: 1, conflict_version: "0" });
        await clock.tick();
        expect(note.element.querySelector<HTMLImageElement>(".notes-image img")?.src).toContain("version=1");
        expect(store.read(id)?.text).toBe(text);
    });
});

test("wiki images refresh beside paragraph embeds for image-like note titles", async () => {
    const text = "Chart\n\n![[map.png]]\n\n![[Map.png#^anchor]]\n";
    await withPage(text, async ({ store, id, note, clock }) => {
        for (let i = 0; i < 30; i++) await Promise.resolve();
        expect(note.element.querySelector<HTMLImageElement>(".notes-image img")?.src).toContain("version=0");
        expect(note.element.querySelector(".notes-embed .cm-content")?.textContent).toContain("North ^anchor");
        expect(store.brokenLinks(id).broken_links).toEqual([]);
        const item = { id: "img_map", hash: "map-hash", mime: "image/png", size: 1 };
        store.saveWithImages({ id, baseRev: 1, text, author: "person" }, [{ path: "map.png", item: item.id }], "chart.md", [item]);
        await clock.tick();
        expect(note.element.querySelector<HTMLImageElement>(".notes-image img")?.src).toContain("version=1");
        expect(note.element.querySelector(".notes-embed .cm-content")?.textContent).toContain("North ^anchor");
    }, undefined, { beforeOpen: store => { store.create({ title: "Map.png", text: "North ^anchor", author: "person" }); } });
});

test("@core delayed polling result does not overwrite a completed save", async () => {
    let release: (() => void) | undefined;
    const gate = new Promise<void>(resolve => { release = resolve; });
    try {
        await withPage("crow\n\ntreasure\n", async ({ store, id, note, editor, clock }) => {
            store.save({ id, baseRev: 1, text: "crow\n\ngold\n", author: "agent:deck" });
            await clock.tick();
            editor.dispatch({ changes: { from: 4, insert: " sails" } });
            expect(await note.flush()).toBe(true);
            expect(store.read(id)!.text).toBe("crow sails\n\ngold\n");
            release!();
            for (let i = 0; i < 30; i++) await Promise.resolve();
            expect(editor.state.doc.toString()).toBe("crow sails\n\ngold\n");
            expect(store.read(id)!.text).toBe("crow sails\n\ngold\n");
            expect(note.element.querySelectorAll(".notes-conflict-box")).toHaveLength(0);
        }, async result => { await gate; return result; });
    } finally {
        release?.();
    }
});

test("live revisions preserve link following, embeds, backlinks and Copy link", async () => {
    let targetId = "";
    let referenceId = "";
    const opened: Array<[string, number | null]> = [];
    await withPage("Earlier", async ({ store, id, note, editor, clock }) => {
        const copied: string[] = [];
        Object.defineProperty(navigator, "platform", { configurable: true, value: "MacIntel" });
        Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText: async (text: string) => { copied.push(text); } } });
        store.save({ id, baseRev: 1, text: "Look [[Crow#^abc123]]\n\n![[Crow#^abc123]]", author: "person" });
        await clock.tick();
        expect(editor.state.doc.toString()).toBe("Look [[Crow#^abc123]]\n\n![[Crow#^abc123]]");
        expect(note.element.querySelector(".notes-embed .cm-content")?.textContent).toContain("North star ^abc123");
        editor.posAtCoords = () => 8;
        editor.contentDOM.dispatchEvent(new window.MouseEvent("click", { bubbles: true, cancelable: true, metaKey: true }));
        for (let i = 0; i < 30; i++) await Promise.resolve();
        expect(opened).toEqual([[targetId, 0]]);
        const backlink = Array.from(note.element.querySelectorAll(".notes-backlinks button"))
            .find(button => button.textContent?.includes("Log"));
        expect(backlink).toBeDefined();
        (backlink as HTMLButtonElement).click();
        expect(opened).toEqual([[targetId, 0], [referenceId, 0]]);
        editor.posAtCoords = () => 0;
        editor.contentDOM.dispatchEvent(new window.MouseEvent("contextmenu", { bubbles: true, cancelable: true }));
        (note.element.querySelector('.notes-context-menu [role="menuitem"]') as HTMLButtonElement).click();
        for (let i = 0; i < 60; i++) await Promise.resolve();
        const match = /^\[\[Chart#\^([a-z0-9]{6})\]\]$/.exec(copied[0] ?? "");
        expect(match).not.toBeNull();
        expect(store.resolveLink("Chart", match![1])).toMatchObject({ status: "resolved", line: 0 });
        expect(store.read(id)?.text).toContain(`Look [[Crow#^abc123]] ^${match![1]}`);
    }, undefined, {
        beforeOpen: (store) => {
            targetId = store.create({ title: "Crow", text: "North star ^abc123", author: "person" }).id;
            referenceId = store.create({ title: "Log", text: "See [[Chart]]", author: "person" }).id;
        },
        open: (id, paragraph) => opened.push([id, paragraph]),
    });
});

test("live revisions refresh self-embeds and backlinks", async () => {
    const base = "Before\n\n![[Chart#^anchor]]\n\nOld treasure ^anchor";
    await withPage(base, async ({ store, id, note, editor, clock }) => {
        for (let i = 0; i < 30; i++) await Promise.resolve();
        expect(note.element.querySelector(".notes-embed .cm-content")?.textContent).toContain("Old treasure");
        expect(note.element.querySelectorAll(".notes-backlink")).toHaveLength(1);
        const changed = "Before\n\n![[Chart#^anchor]]\n\nNew treasure ^anchor\n\n[[Chart]]";
        store.save({ id, baseRev: 1, text: changed, author: "person" });
        await clock.tick();
        expect(editor.state.doc.toString()).toBe(changed);
        expect(note.element.querySelector(".notes-embed .cm-content")?.textContent).toContain("New treasure");
        const backlinks = Array.from(note.element.querySelectorAll(".notes-backlink span"), item => item.textContent);
        expect(backlinks).toHaveLength(2);
        expect(backlinks).toContain("Chart");
    });
});

test("Copy link maps the selected paragraph across a live revision", async () => {
    await withPage("First\nSecond\nThird", async ({ store, id, note, editor, clock }) => {
        const copied: string[] = [];
        Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText: async (text: string) => { copied.push(text); } } });
        editor.posAtCoords = () => 6;
        editor.contentDOM.dispatchEvent(new window.MouseEvent("contextmenu", { bubbles: true, cancelable: true }));
        store.save({ id, baseRev: 1, text: "New\nFirst\nSecond\nThird", author: "person" });
        await clock.tick();
        expect(editor.state.doc.toString()).toBe("New\nFirst\nSecond\nThird");
        (note.element.querySelector('.notes-context-menu [role="menuitem"]') as HTMLButtonElement).click();
        for (let i = 0; i < 60; i++) await Promise.resolve();
        const match = /^\[\[Chart#\^([a-z0-9]{6})\]\]$/.exec(copied[0] ?? "");
        expect(match).not.toBeNull();
        expect(store.read(id)?.text).toBe(`New\nFirst\nSecond ^${match![1]}\nThird`);
        expect(store.resolveLink("Chart", match![1])).toMatchObject({ status: "resolved", line: 2 });
    });
});

test("Copy link uses a remotely renamed title after a live revision", async () => {
    await withPage("First\nSecond", async ({ store, id, note, editor, clock }) => {
        const copied: string[] = [];
        Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText: async (text: string) => { copied.push(text); } } });
        store.rename(id, "New Chart");
        store.save({ id, baseRev: 1, text: "Intro\nFirst\nSecond", author: "person" });
        await clock.tick();
        editor.posAtCoords = () => 6;
        editor.contentDOM.dispatchEvent(new window.MouseEvent("contextmenu", { bubbles: true, cancelable: true }));
        (note.element.querySelector('.notes-context-menu [role="menuitem"]') as HTMLButtonElement).click();
        for (let i = 0; i < 60; i++) await Promise.resolve();
        const match = /^\[\[New Chart#\^([a-z0-9]{6})\]\]$/.exec(copied[0] ?? "");
        expect(match).not.toBeNull();
        expect(store.resolveLink("New Chart", match![1])).toMatchObject({ status: "resolved", line: 1 });
        expect((note.element.querySelector(".notes-title") as HTMLInputElement).value).toBe("New Chart");
    });
});

test("@core Copy link preserves typing while a remote revision arrives", async () => {
    let release!: () => void;
    let started = false;
    const gate = new Promise<void>(resolve => { release = resolve; });
    try {
        await withPage("First\nSecond\nThird", async ({ store, id, note, editor, clock }) => {
            const copied: string[] = [];
            Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText: async (text: string) => { copied.push(text); } } });
            editor.posAtCoords = () => 6;
            editor.contentDOM.dispatchEvent(new window.MouseEvent("contextmenu", { bubbles: true, cancelable: true }));
            (note.element.querySelector('.notes-context-menu [role="menuitem"]') as HTMLButtonElement).click();
            for (let i = 0; i < 30; i++) await Promise.resolve();
            expect(started).toBe(true);
            store.save({ id, baseRev: 1, text: "New\nFirst\nSecond\nThird", author: "person" });
            editor.dispatch({ changes: { from: editor.state.doc.length, insert: " local" } });
            await clock.tick();
            release();
            for (let i = 0; i < 60; i++) await Promise.resolve();
            const match = /^\[\[Chart#\^([a-z0-9]{6})\]\]$/.exec(copied[0] ?? "");
            expect(match).not.toBeNull();
            expect(editor.state.doc.toString()).toBe(`New\nFirst\nSecond ^${match![1]}\nThird local`);
            expect(await note.flush()).toBe(true);
            expect(store.read(id)?.text).toBe(`New\nFirst\nSecond ^${match![1]}\nThird local`);
        }, undefined, { beforeBlockId: async () => { started = true; await gate; } });
    } finally { release(); }
});

test("Copy link refuses when a live revision changed the chosen paragraph", async () => {
    await withPage("First\nSecond\nThird", async ({ store, id, note, editor, clock }) => {
        const copied: string[] = [];
        Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText: async (text: string) => { copied.push(text); } } });
        editor.posAtCoords = () => 6;
        editor.contentDOM.dispatchEvent(new window.MouseEvent("contextmenu", { bubbles: true, cancelable: true }));
        store.save({ id, baseRev: 1, text: "First\nChanged\nThird", author: "person" });
        await clock.tick();
        (note.element.querySelector('.notes-context-menu [role="menuitem"]') as HTMLButtonElement).click();
        for (let i = 0; i < 30; i++) await Promise.resolve();
        expect(copied).toEqual([]);
        expect(note.element.querySelector(".notes-status")?.textContent).toContain("paragraph changed");
        expect(store.read(id)?.text).toBe("First\nChanged\nThird");
    });
});

test("Copy link refuses to proceed while a live conflict is unresolved", async () => {
    let blockRequests = 0;
    await withPage("a\nb\nc\n", async ({ store, id, note, editor, clock }) => {
        const copied: string[] = [];
        Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText: async (text: string) => { copied.push(text); } } });
        editor.dispatch({ changes: { from: 2, to: 3, insert: "draft" } });
        store.save({ id, baseRev: 1, text: "a\nremote\nc\n", author: "person" });
        await clock.tick();
        expect(note.element.querySelector(".notes-conflict-box")).not.toBeNull();
        editor.posAtCoords = () => 3;
        editor.contentDOM.dispatchEvent(new window.MouseEvent("contextmenu", { bubbles: true, cancelable: true }));
        (note.element.querySelector('.notes-context-menu [role="menuitem"]') as HTMLButtonElement).click();
        for (let i = 0; i < 40; i++) await Promise.resolve();
        expect(blockRequests).toBe(0);
        expect(copied).toEqual([]);
        expect(editor.state.doc.toString()).toContain("draft");
        expect(store.read(id)?.text).toBe("a\nremote\nc\n");
    }, undefined, { beforeBlockId: async () => { blockRequests++; } });
});

test("@core a remote edit does not amplify saves during a typing burst", async () => {
    const base = "crow sails\n\ntreasure map\n";
    await withPage(base, async ({ store, id, note, editor, clock, saveResults }) => {
        for (let index = 0; index < 25; index++) {
            const end = editor.state.doc.line(1).to;
            editor.dispatch({ changes: { from: end, insert: "x" }, selection: { anchor: 1, head: 4 } });
            if (index === 4) {
                store.save({ id, baseRev: 1, text: "crow sails\n\ngolden map\n", author: "agent:deck" });
                await clock.tick();
                expect(saveResults()).toHaveLength(1);
            }
            await Bun.sleep(80);
        }
        const expected = `crow sails${"x".repeat(25)}\n\ngolden map\n`;
        await waitForStore(() => store.read(id)!.text === expected);
        await settle();
        expect(editor.state.doc.toString()).toBe(expected);
        expect(store.read(id)!.text).toBe(expected);
        expect(saveResults().length + 1).toBeLessThanOrEqual(3);
        expect(editor.state.selection.main.anchor).toBe(1);
        expect(editor.state.selection.main.head).toBe(4);
        expect(undo(editor)).toBe(true);
        expect(editor.state.doc.toString()).toContain("\n\ngolden map\n");
        expect(editor.state.doc.toString()).not.toBe(expected);
        expect(await note.flush()).toBe(true);
        expect(store.read(id)!.text).toBe(editor.state.doc.toString());
    }, undefined, async result => { await Bun.sleep(180); return result; });
}, 10000);

test("@core remote marks stay on the remote line while later typing remains unsaved", async () => {
    let release!: () => void;
    const gate = new Promise<void>(resolve => { release = resolve; });
    try {
        await withPage("crow sails\n\ntreasure map\n", async ({ store, id, note, editor, clock, saveResults }) => {
            editor.dispatch({ changes: { from: 10, insert: " north" } });
            store.save({ id, baseRev: 1, text: "crow sails\n\ngolden map\n", author: "agent:deck" });
            await clock.tick();
            expect(saveResults()).toHaveLength(1);
            editor.dispatch({ changes: { from: editor.state.doc.line(1).to, insert: " aboard" } });
            release();
            await settle();
            expect(store.read(id)!.text).toBe("crow sails north\n\ngolden map\n");
            expect(editor.state.doc.toString()).toBe("crow sails north aboard\n\ngolden map\n");
            expect(saveResults()).toHaveLength(1);
            const labels = note.element.querySelectorAll(".notes-remote-label");
            const marked = note.element.querySelectorAll(".notes-remote-line");
            const lines = Array.from(note.element.querySelectorAll(".cm-line"));
            const localLine = lines.find(line => line.textContent?.includes("crow sails north aboard"));
            const remoteLine = lines.find(line => line.textContent?.includes("golden map"));
            expect(labels).toHaveLength(1);
            expect(marked).toHaveLength(1);
            expect(remoteLine).toBe(marked[0]);
            expect(remoteLine?.contains(labels[0]!)).toBe(true);
            expect(localLine).toBeDefined();
            expect(localLine?.classList.contains("notes-remote-line")).toBe(false);
            expect(localLine?.querySelector(".notes-remote-label")).toBeNull();
        }, undefined, async result => { await gate; return result; });
    } finally {
        release();
    }
});

test("@core a conflict and later typing survive an in-flight poll save", async () => {
    let release!: () => void;
    const gate = new Promise<void>(resolve => { release = resolve; });
    try {
        await withPage("crow\n\nmap\n", async ({ store, id, note, editor, clock, saveResults }) => {
            editor.dispatch({ changes: { from: 0, to: 4, insert: "pirate" } });
            store.save({ id, baseRev: 1, text: "raven\n\nmap\n", author: "agent:deck" });
            await clock.tick();
            expect(saveResults()).toHaveLength(1);
            for (const character of " crew") {
                editor.dispatch({ changes: { from: editor.state.doc.line(1).to, insert: character } });
                await Bun.sleep(30);
            }
            release();
            await waitForStore(() => store.conflicts(id, { state: "open" }).conflicts[0]?.mine === "pirate crew");
            await settle();
            expect(note.element.querySelectorAll(".notes-conflict-box")).toHaveLength(1);
            expect(editor.state.doc.toString()).toBe("pirate crew\n\nmap\n");
            expect(store.read(id)!.text).toBe("raven\n\nmap\n");
            expect(store.conflicts(id, { state: "open" }).conflicts.map(conflict => conflict.mine)).toEqual(["pirate crew"]);
            expect(saveResults().length + 1).toBeLessThanOrEqual(3);
        }, undefined, async result => { await gate; return result; });
    } finally {
        release();
    }
}, 10000);

test("@core closing flushes typing during an in-flight poll save", async () => {
    let release!: () => void;
    const gate = new Promise<void>(resolve => { release = resolve; });
    try {
        await withPage("crow\n\nmap\n", async ({ store, id, note, editor, clock, saveResults }) => {
            editor.dispatch({ changes: { from: 4, insert: " sails" } });
            store.save({ id, baseRev: 1, text: "crow\n\ngolden map\n", author: "agent:deck" });
            await clock.tick();
            expect(saveResults()).toHaveLength(1);
            editor.dispatch({ changes: { from: editor.state.doc.line(1).to, insert: " north" } });
            let closed = false;
            const closing = note.flush().then(saved => { closed = saved; return saved; });
            editor.dispatch({ changes: { from: editor.state.doc.line(1).to, insert: " aboard" } });
            await settle();
            expect(closed).toBe(false);
            release();
            expect(await closing).toBe(true);
            note.destroy();
            expect(saveResults()).toHaveLength(2);
            expect(store.read(id)!.text).toBe("crow sails north aboard\n\ngolden map\n");
        }, undefined, async result => { await gate; return result; });
    } finally {
        release();
    }
});

test("@core remote edit merges with typing, preserves cursor and undo, and marks only remote text", async () => {
    const base = "crow sails\n\ntreasure map\n";
    await withPage(base, async ({ store, id, note, editor, clock }) => {
        editor.dispatch({ changes: { from: 10, insert: " north" }, selection: { anchor: 16 } });
        store.save({ id, baseRev: 1, text: "crow sails\n\ngolden map\n", author: "agent:deck" });
        await clock.tick();
        expect(editor.state.doc.toString()).toBe("crow sails north\n\ngolden map\n");
        expect(editor.state.selection.main.head).toBe(16);
        expect(note.element.querySelector(".notes-remote-label")?.textContent).toBe("agent, rev 2");
        expect(await note.flush()).toBe(true);
        expect(store.read(id)!.text).toBe("crow sails north\n\ngolden map\n");
        expect(note.element.querySelectorAll(".notes-remote-label")).toHaveLength(1);
        expect(undo(editor)).toBe(true);
        expect(editor.state.doc.toString()).toBe("crow sails\n\ngolden map\n");
        expect(await note.flush()).toBe(true);
        expect(store.read(id)!.text).toBe("crow sails\n\ngolden map\n");
        expect(note.element.querySelectorAll(".notes-remote-label")).toHaveLength(1);
        const pos = editor.state.doc.toString().indexOf("golden");
        editor.dispatch({ changes: { from: pos, insert: "new " } });
        expect(note.element.querySelectorAll(".notes-remote-label")).toHaveLength(0);
        expect(await note.flush()).toBe(true);
        expect(note.element.querySelectorAll(".notes-remote-label")).toHaveLength(0);
    });
});

test("shared embeds survive unrelated typing and refresh on target revision", async () => {
    let target = "";
    await withPage("Start\n\n![[Crow#^anchor]]\n\n![[Crow#^anchor]]", async ({ store, note, editor, clock }) => {
        let requests = 0;
        const resolve = store.resolveLink.bind(store);
        store.resolveLink = (...args) => { requests++; return resolve(...args); };
        for (let i = 0; i < 30; i++) await Promise.resolve();
        const embeds = Array.from(note.element.querySelectorAll(".notes-embed .cm-editor"));
        expect(embeds).toHaveLength(2);
        expect(requests).toBe(1);
        editor.dispatch({ changes: { from: 0, insert: "Local " } });
        for (let i = 0; i < 30; i++) await Promise.resolve();
        expect(requests).toBe(1);
        expect(Array.from(note.element.querySelectorAll(".notes-embed .cm-editor"))).toEqual(embeds);
        expect(await note.flush()).toBe(true);
        store.save({ id: target, baseRev: 1, text: "New ^anchor", author: "person" });
        await clock.tick();
        expect(requests).toBe(2);
        expect(Array.from(note.element.querySelectorAll(".notes-embed .cm-content"), el => el.textContent)).toEqual(["New ^anchor", "New ^anchor"]);
    }, undefined, { beforeOpen: store => { target = store.create({ title: "Crow", text: "Old ^anchor", author: "person" }).id; } });
});

test("scroll maps block IDs and server revisions through local edits", async () => {
    await withPage("First\nTarget ^anchor\nLast", async ({ store, id, note, editor, clock }) => {
        editor.dispatch({ changes: { from: 0, insert: "Local\n" } });
        await note.scrollToParagraph(1, "anchor", 1);
        expect(editor.state.selection.main.head).toBe(editor.state.doc.toString().indexOf("Target"));
        store.save({ id, baseRev: 1, text: "Remote\nFirst\nTarget ^anchor\nLast", author: "person" });
        await clock.tick();
        editor.dispatch({ changes: { from: 0, insert: "Draft\n" } });
        await note.scrollToParagraph(1, null, 1);
        expect(editor.state.selection.main.head).toBe(editor.state.doc.toString().indexOf("Target"));
    });
});

test("Copy link escapes titles and the copied link follows", async () => {
    const opened: Array<[string, number | null]> = [];
    await withPage("Treasure", async ({ store, id, note, editor, clock }) => {
        store.rename(id, "C#] chart");
        store.save({ id, baseRev: 1, text: "Treasure!", author: "person" });
        await clock.tick();
        const copied: string[] = [];
        Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText: async (text: string) => { copied.push(text); } } });
        Object.defineProperty(navigator, "platform", { configurable: true, value: "MacIntel" });
        editor.posAtCoords = () => 0;
        editor.contentDOM.dispatchEvent(new window.MouseEvent("contextmenu", { bubbles: true, cancelable: true }));
        (note.element.querySelector('.notes-context-menu [role="menuitem"]') as HTMLButtonElement).click();
        for (let i = 0; i < 60; i++) await Promise.resolve();
        expect(copied[0]).toMatch(/^\[\[C\\#\\\] chart#\^[a-z0-9]{6}\]\]$/);
        editor.dispatch({ changes: { from: editor.state.doc.length, insert: `\n${copied[0]}` } });
        editor.posAtCoords = () => editor.state.doc.toString().indexOf("[[") + 2;
        editor.contentDOM.dispatchEvent(new window.MouseEvent("click", { bubbles: true, cancelable: true, metaKey: true }));
        for (let i = 0; i < 30; i++) await Promise.resolve();
        expect(opened).toEqual([[id, 0]]);
    }, undefined, { open: (id, paragraph) => opened.push([id, paragraph]) });
});
