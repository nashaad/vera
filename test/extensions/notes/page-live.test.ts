import { expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { undo } from "@codemirror/commands";
import { EditorView } from "@codemirror/view";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { NotesApiError, type NotesApi } from "../../../extensions/notes/browser/api.ts";
import type { ConflictChoice, NoteConflictUpdate, SaveNoteResult } from "../../../extensions/notes/types.ts";
import { NoteView } from "../../../extensions/notes/browser/note-view.ts";
import { placeConflict } from "../../../extensions/notes/browser/conflict-placement.ts";
import { ConflictChangedError, ConflictUnanchoredError, NotesStore } from "../../../extensions/notes/store.ts";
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

async function withPage(text: string, run: (page: {
    store: NotesStore; id: string; note: NoteView; editor: EditorView; clock: Clock;
    reopen: () => Promise<{ note: NoteView; editor: EditorView }>;
    seedConflicts: () => void;
    seedManyConflicts: (count: number) => void;
    saveResults: () => readonly { updates: readonly NoteConflictUpdate[]; result: SaveNoteResult }[];
    conflictStates: () => readonly { state: string; folded_into: number | null }[];
}) => Promise<void>, delayChanges?: (result: ReturnType<NotesStore["changes"]>) => Promise<ReturnType<NotesStore["changes"]>>, delaySave?: (result: ReturnType<NotesStore["save"]>) => Promise<ReturnType<NotesStore["save"]>>): Promise<void> {
    const restoreDOM = installDOM();
    const root = mkdtempSync(join(tmpdir(), "notes-page-live-"));
    let store: NotesStore | undefined;
    let note: NoteView | undefined;
    try {
        store = NotesStore.open(join(root, "notes.db"));
        const db = store;
        const created = db.create({ title: "Chart", text, author: "person" });
        const results: Array<{ updates: readonly NoteConflictUpdate[]; result: SaveNoteResult }> = [];
        const api = {
            head: async (id: string) => ({ rev: db.head(id) }),
            changes: async (id: string, from: number) => {
                const result = db.changes(id, from);
                return delayChanges ? delayChanges(result) : result;
            },
            save: async (id: string, baseRev: number, value: string, conflictUpdates?: readonly NoteConflictUpdate[]) => {
                const result = db.save({ id, baseRev, text: value, author: "person", conflictUpdates });
                results.push({ updates: conflictUpdates ?? [], result });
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
            rename: async (id: string, title: string) => db.rename(id, title),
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
        note = new NoteView(api, created.id, { title: created.title, text, rev: created.headRev }, () => {}, new FakeDesktop(), { pollTiming: clock });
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
    test(`@core a conflict ${action} elsewhere rejects its draft without blocking text or polling`, async () => {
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
            expect(await note.flush()).toBe(true);
            const save = saveResults().find(item => (item.result.rejected_conflict_updates ?? []).includes(conflict.id));
            expect(save?.updates.map(update => update.id)).toEqual([conflict.id]);
            expect(save?.result.rejected_conflict_updates).toEqual([conflict.id]);
            expect(store.read(id)!.text).toBe("captain raven\n\nchart\n");
            expect(editor.state.doc.toString()).toBe("captain raven\n\nchart\n");
            expect(note.element.querySelectorAll(".notes-conflict-box")).toHaveLength(action === "resolved" ? 0 : 1);
            store.save({ id, baseRev: store.head(id), text: "captain raven\n\ngolden chart\n", author: "agent:deck" });
            await clock.tick();
            expect(editor.state.doc.toString()).toBe("captain raven\n\ngolden chart\n");
            expect(note.element.querySelector(".notes-status")?.textContent).not.toContain("paused");
        });
    });
}

test("@core a rejected draft preserves other typing while the save is in flight", async () => {
    let wait = false;
    let release: (() => void) | undefined;
    const gate = new Promise<void>(resolve => { release = resolve; });
    try {
        await withPage("crow\n\nmap\n", async ({ store, id, note, editor, clock, saveResults }) => {
            editor.dispatch({ changes: { from: 0, to: 4, insert: "pirate" } });
            store.save({ id, baseRev: 1, text: "raven\n\nmap\n", author: "agent:deck" });
            await clock.tick();
            expect(await note.flush()).toBe(true);
            const conflict = store.conflicts(id, { state: "open" }).conflicts[0]!;
            store.resolve({ conflict: conflict.id, choice: "edited", text: "captain raven", author: "agent:deck" });
            editor.dispatch({ changes: { from: 0, to: 6, insert: "pirate captain" } });
            const map = editor.state.doc.toString().indexOf("map");
            editor.dispatch({ changes: { from: map, to: map + 3, insert: "chart" } });
            wait = true;
            const saving = note.flush();
            await settle();
            const end = editor.state.doc.toString().indexOf("chart") + 5;
            editor.dispatch({ changes: { from: end, insert: " aboard" } });
            wait = false;
            release!();
            expect(await saving).toBe(true);
            expect(saveResults().some(item => item.result.rejected_conflict_updates?.includes(conflict.id))).toBe(true);
            expect(editor.state.doc.toString()).toBe("captain raven\n\nchart aboard\n");
            expect(store.read(id)!.text).toBe("captain raven\n\nchart aboard\n");
        }, undefined, async result => { if (wait) await gate; return result; });
    } finally { release?.(); }
});

test("@core joined conflict groups larger than the per-save cap are sent in batches", async () => {
    const count = 55;
    const base = Array.from({ length: count }, (_, index) => `crow ${index}`).join("\n\n") + "\n";
    await withPage(base, async ({ store, id, reopen, seedManyConflicts, saveResults }) => {
        seedManyConflicts(count);
        const { note, editor } = await reopen();
        expect(store.conflicts(id, { state: "open" }).conflicts).toHaveLength(count);
        const current = editor.state.doc.toString();
        editor.dispatch({ changes: { from: current.indexOf("\n\n"), to: current.lastIndexOf("\n\n") + 2, insert: " " } });
        expect(await note.flush()).toBe(true);
        const sent = saveResults().filter(item => item.updates.length > 0);
        expect(sent.map(item => item.updates.reduce((sum, update) => sum + 1 + (update.foldIds?.length ?? 0), 0))).toEqual([50, 6]);
        expect(sent.every(item => (item.result.rejected_conflict_updates ?? []).length === 0)).toBe(true);
        expect(sent[0]!.updates[0]).toMatchObject({ deferMine: true, mine: "" });
        expect(sent[1]!.updates[0]!.deferMine).toBeUndefined();
        expect(store.read(id)!.text).toBe(base);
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
    await withPage("first crow\n\nsecond crow\n\nmap\n", async ({ store, id, reopen, seedConflicts, saveResults }) => {
        seedConflicts();
        const { note, editor } = await reopen();
        const current = editor.state.doc.toString();
        editor.dispatch({ changes: [
            { from: 0, to: "first crow".length, insert: "a".repeat(size) },
            { from: current.indexOf("second crow"), to: current.indexOf("second crow") + "second crow".length, insert: "b".repeat(size) },
            { from: current.indexOf("map"), to: current.indexOf("map") + 3, insert: "chart" },
        ] });
        const ok = await note.flush();
        expect({ ok, status: note.element.querySelector(".notes-status")?.textContent }).toEqual({ ok: true, status: "Saved" });
        const sent = saveResults().filter(item => item.updates.length > 0);
        expect(sent.map(item => item.updates.length)).toEqual([1, 1]);
        expect(sent.map(item => item.updates[0]!.mine.length)).toEqual([size, size]);
        expect(store.read(id)!.text).toBe("first crow\n\nsecond crow\n\nchart\n");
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
        await withPage(base, async ({ store, id, reopen, seedManyConflicts, saveResults }) => {
            seedManyConflicts(count);
            const { note, editor } = await reopen();
            const current = editor.state.doc.toString();
            editor.dispatch({ changes: { from: current.indexOf("\n\n"), to: current.lastIndexOf("\n\n") + 2, insert: " " } });
            hold = true;
            const saving = note.flush();
            await settle();
            const open = store.conflicts(id, { state: "open" }).conflicts;
            expect(open).toHaveLength(6);
            const partial = open.find(conflict => conflict.at === 0)!;
            expect(partial.mine).toBe(paragraphs.slice(0, 50).join("\n\n"));
            expect(store.resolve({ conflict: partial.id, choice: "mine", author: "agent:deck" })).toEqual({ rev: 1 });
            expect(store.read(id)!.text).toBe(base);
            hold = false;
            release!();
            expect(await saving).toBe(true);
            expect(saveResults().some(item => item.result.rejected_conflict_updates?.includes(partial.id))).toBe(true);
            expect(store.read(id)!.text).toBe(base);
            expect(editor.state.doc.toString()).toBe(base);
            expect(store.conflicts(id, { state: "open" }).conflicts).toHaveLength(5);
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
        await withPage(base, async ({ store, id, reopen, seedConflicts, conflictStates }) => {
            seedConflicts();
            const initial = await reopen();
            expect(initial.note.element.querySelectorAll(".notes-conflict-box")).toHaveLength(2);
            const separator = initial.editor.state.doc.toString().indexOf("\n\n");
            initial.editor.dispatch({ changes: { from: separator, to: separator + 2, insert: " " } });
            expect(await initial.note.flush()).toBe(true);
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
            const head = store.head.bind(store);
            store.head = (noteId) => { heads++; return head(noteId); };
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
