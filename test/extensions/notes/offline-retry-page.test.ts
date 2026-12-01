import { expect, test } from "bun:test";
import { EditorView } from "@codemirror/view";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { NotesOfflineError, type LeavingSave, type NotesApi } from "../../../extensions/notes/browser/api.ts";
import { NoteView } from "../../../extensions/notes/browser/note-view.ts";
import { placeConflict } from "../../../extensions/notes/browser/conflict-placement.ts";
import type { SaveLoop } from "../../../extensions/notes/browser/save-loop.ts";
import { NotesStore } from "../../../extensions/notes/store.ts";
import type { NoteConflictUpdate, NoteSaveEditor, SaveNoteResult } from "../../../extensions/notes/types.ts";
import { installDOM } from "../../../packages/notes/test/dom.ts";
import { FakeDesktop } from "./page-desktop-fake.ts";

async function settle(): Promise<void> {
    for (let i = 0; i < 60; i++) await Promise.resolve();
}

async function withPage(run: (page: {
    store: NotesStore; id: string; note: NoteView; editor: EditorView;
    reopen: () => Promise<{ note: NoteView; editor: EditorView }>;
    intercept: (fn: (result: SaveNoteResult, leaving: boolean) => Promise<SaveNoteResult>) => void;
    beforeSave: (fn: (leaving: boolean) => Promise<void>) => void;
    beforeConflicts: (fn: () => Promise<void>) => void;
}) => Promise<void>): Promise<void> {
    const restore = installDOM();
    const root = mkdtempSync(join(tmpdir(), "notes-retry-page-"));
    const store = NotesStore.open(join(root, "notes.db"));
    const created = store.create({ title: "Chart", text: "crow\n\nship sails toward island\n", author: "person" });
    let hook = async (result: SaveNoteResult, _leaving: boolean) => result;
    let before = async (_leaving: boolean): Promise<void> => {};
    let beforeConflicts = async (): Promise<void> => {};
    const api = {
        head: async (id: string) => store.headState(id),
        changes: async (id: string, from: number) => store.changes(id, from),
        read: async (id: string) => {
            const current = store.read(id)!;
            return { rev: current.headRev, title: current.title, text: current.text };
        },
        revision: async (id: string, rev: number) => ({ text: store.revision(id, rev) }),
        save: async (id: string, baseRev: number, text: string, conflictUpdates?: readonly NoteConflictUpdate[], editor?: NoteSaveEditor) => {
            await before(false);
            return hook(store.save({ id, baseRev, text, conflictUpdates, editor, author: "person" }), false);
        },
        saveLeaving: async (id: string, baseRev: number, leaving: LeavingSave, conflictUpdates: readonly NoteConflictUpdate[], editor: NoteSaveEditor) => {
            await before(true);
            return hook(store.save({ id, baseRev, ...leaving, conflictUpdates, editor, author: "person" }), true);
        },
        conflicts: async (id: string, state: "open" | "resolved" = "open") => {
            const page = store.conflicts(id, { state });
            await beforeConflicts();
            return { conflicts: page.conflicts, next_before: page.nextBefore };
        },
        backlinks: async () => ({ backlinks: [], next_cursor: null }),
    } as unknown as NotesApi;
    let note: NoteView;
    const open = () => {
        const current = store.read(created.id)!;
        const initialConflicts = store.conflicts(created.id, { state: "open" }).conflicts.map(conflict => ({
            conflict, placement: placeConflict(conflict, store.revision(created.id, conflict.rev), current.text),
        }));
        note = new NoteView(api, created.id, { title: current.title, text: current.text, rev: current.headRev }, () => {}, new FakeDesktop(), {
            initialConflicts, pollTiming: { now: () => 0, setTimer: () => 0 as unknown as ReturnType<typeof setTimeout>, clearTimer: () => {} },
        });
        document.body.append(note.element);
        const editor = EditorView.findFromDOM(note.element.querySelector(".cm-editor")!);
        if (!editor) throw new Error("Editor not found");
        return { note, editor };
    };
    try {
        const page = open();
        await run({ store, id: created.id, ...page, intercept: fn => { hook = fn; }, beforeSave: fn => { before = fn; }, beforeConflicts: fn => { beforeConflicts = fn; }, reopen: async () => {
            note.destroy();
            note.element.remove();
            const reopened = open();
            await settle();
            return reopened;
        } });
    } finally {
        note!.destroy();
        store.close();
        rmSync(root, { recursive: true, force: true });
        restore();
    }
}

function replace(editor: EditorView, from: string, to: string): void {
    const at = editor.state.doc.toString().indexOf(from);
    expect(at).toBeGreaterThanOrEqual(0);
    editor.dispatch({ changes: { from: at, to: at + from.length, insert: to } });
}

test("@core page retry preserves offline overlap and an existing conflict after reload", async () => {
    await withPage(async ({ store, id, note, editor, reopen, intercept }) => {
        store.save({ id, baseRev: 1, text: "raven\n\nship sails toward island\n", author: "other" });
        store.save({ id, baseRev: 1, text: "pirate\n\nship sails toward island\n", author: "person" });
        const initialRows = store.conflicts(id, { state: "open" }).conflicts;
        expect(initialRows).toHaveLength(1);
        const existingConflictId = initialRows[0]!.id;
        const page = await reopen();
        expect(page.note.element.querySelectorAll(".notes-conflict-box")).toHaveLength(1);
        expect(page.note.element.querySelector(".notes-conflict-box")!.textContent).toContain("pirate");
        let lose = true;
        intercept(async result => {
            if (lose) { lose = false; throw new NotesOfflineError(); }
            return result;
        });
        replace(page.editor, "island", "island safely");
        expect(await page.note.flush()).toBe(false);
        replace(page.editor, "island", "lagoon");
        const head = store.read(id)!;
        store.save({ id, baseRev: head.headRev, text: head.text.replace("island", "harbor"), author: "other" });
        const retried = await page.note.flush();
        expect({ retried, status: page.note.element.querySelector(".notes-status")?.textContent }).toEqual({ retried: true, status: "Saved. 2 conflicts open." });
        const rows = store.conflicts(id, { state: "open" }).conflicts;
        expect(rows).toHaveLength(2);
        const existingConflict = rows.find(row => row.id === existingConflictId);
        const overlapConflict = rows.find(row => row.id !== existingConflictId);
        expect(existingConflict?.mine).toContain("pirate");
        expect(existingConflict?.kept).toContain("raven");
        expect(overlapConflict?.mine).toContain("lagoon");
        expect(overlapConflict?.kept).toContain("harbor");
        const durable = [store.read(id)!.text, ...rows.flatMap(row => [row.mine, row.kept])].join("\n");
        expect(durable).toContain("harbor");
        expect(durable).toContain("lagoon");
        const returned = await reopen();
        expect(returned.note.element.textContent).toContain("pirate");
        expect(returned.note.element.querySelectorAll(".notes-conflict-box").length).toBeGreaterThanOrEqual(1);
        expect([returned.editor.state.doc.toString(), returned.note.element.textContent].join("\n")).toContain("lagoon");
    });
});

test("@core an unanswered conflict save keeps both drafts after reopening", async () => {
    await withPage(async ({ store, id, note, editor, reopen, intercept }) => {
        store.save({ id, baseRev: 1, text: "crow\n\nship sails toward harbor\n", author: "other" });
        let lostConflict: number | undefined;
        intercept(async result => {
            if (lostConflict === undefined) {
                expect(result.conflicts).toHaveLength(1);
                lostConflict = result.conflicts[0]!.id;
                throw new NotesOfflineError();
            }
            return result;
        });
        replace(editor, "island", "lagoon");
        expect(await note.flush()).toBe(false);
        replace(editor, "lagoon", "lagoon safely");
        expect(await note.flush()).toBe(true);
        const saved = store.read(id)!.text;
        const conflicts = store.conflicts(id, { state: "open" }).conflicts;
        expect(saved).toContain("harbor");
        expect(conflicts).toHaveLength(2);
        expect(conflicts.find(row => row.id === lostConflict)?.mine).toContain("lagoon");
        expect(conflicts.find(row => row.id === lostConflict)?.mine).not.toContain("safely");
        expect(conflicts.find(row => row.id !== lostConflict)?.mine).toContain("lagoon safely");
        const returned = await reopen();
        expect(returned.editor.state.doc.toString()).toContain("harbor");
        const boxes = [...returned.note.element.querySelectorAll(".notes-conflict-box")].map(box => box.textContent ?? "");
        expect(boxes).toHaveLength(2);
        expect(boxes.filter(text => text.includes("lagoon safely"))).toHaveLength(1);
        expect(boxes.filter(text => text.includes("lagoon") && !text.includes("lagoon safely"))).toHaveLength(1);
    });
});

for (const landed of [true, false]) test(`@core offline retry preserves edits in a conflict when the first save ${landed ? "landed" : "did not land"}`, async () => {
    await withPage(async ({ store, id, note, editor, reopen, intercept, beforeSave }) => {
        store.save({ id, baseRev: 1, text: "raven\n\nship sails toward island\n", author: "other" });
        replace(editor, "crow", "pirate");
        expect(await note.flush()).toBe(true);
        await settle();
        expect(note.element.querySelectorAll(".notes-conflict-box")).toHaveLength(1);
        let lose = true;
        if (landed) intercept(async result => {
            if (lose) { lose = false; throw new NotesOfflineError(); }
            return result;
        });
        else beforeSave(async () => {
            if (lose) { lose = false; throw new NotesOfflineError(); }
        });
        replace(editor, "island", "island safely");
        expect(await note.flush()).toBe(false);
        replace(editor, "pirate", "pirate captain");
        replace(editor, "island", "lagoon");
        const head = store.read(id)!;
        store.save({ id, baseRev: head.headRev, text: head.text.replace("island", "harbor"), author: "other" });
        expect(await note.flush()).toBe(true);
        const rows = store.conflicts(id, { state: "open" }).conflicts;
        const durable = [store.read(id)!.text, ...rows.map(row => row.mine)].join("\n");
        expect(durable).toContain("pirate captain");
        expect(durable).toContain("lagoon");
        expect(durable).toContain("harbor");
        const returned = await reopen();
        expect(returned.note.element.textContent).toContain("pirate captain");
        expect([returned.editor.state.doc.toString(), returned.note.element.textContent].join("\n")).toContain("lagoon");
    });
});

test("@core edits inside a conflict during an offline retry are saved", async () => {
    await withPage(async ({ store, id, note, editor, reopen, intercept }) => {
        store.save({ id, baseRev: 1, text: "raven\n\nship sails toward island\n", author: "other" });
        replace(editor, "crow", "pirate");
        expect(await note.flush()).toBe(true);
        let release!: () => void;
        let arrived!: () => void;
        const gate = new Promise<void>(resolve => { release = resolve; });
        const started = new Promise<void>(resolve => { arrived = resolve; });
        let count = 0;
        intercept(async result => {
            count++;
            if (count === 1) throw new NotesOfflineError();
            if (count === 3) { arrived(); await gate; }
            return result;
        });
        try {
            replace(editor, "island", "island safely");
            expect(await note.flush()).toBe(false);
            replace(editor, "pirate", "pirate captain");
            replace(editor, "island", "lagoon");
            const head = store.read(id)!;
            store.save({ id, baseRev: head.headRev, text: head.text.replace("island", "harbor"), author: "other" });
            const saving = note.flush();
            await started;
            replace(editor, "pirate captain", "pirate captain brave");
            release();
            expect(await saving).toBe(true);
            const rows = store.conflicts(id, { state: "open" }).conflicts;
            const durable = [store.read(id)!.text, ...rows.map(row => row.mine)].join("\n");
            for (const word of ["pirate captain brave", "lagoon", "harbor"]) expect(durable).toContain(word);
            const returned = await reopen();
            expect(returned.note.element.textContent).toContain("pirate captain brave");
        } finally { release(); }
    });
});

test("@core rejected conflict draft survives a superseding leave during offline retry", async () => {
    await withPage(async ({ store, id, note, editor, reopen, intercept, beforeConflicts }) => {
        store.save({ id, baseRev: 1, text: "raven\n\nship sails toward island\n", author: "other" });
        replace(editor, "crow", "pirate");
        expect(await note.flush()).toBe(true);
        const conflict = store.conflicts(id, { state: "open" }).conflicts[0]!;
        let lose = true;
        let rejected = false;
        intercept(async result => {
            if (lose) { lose = false; throw new NotesOfflineError(); }
            if (result.rejected_conflict_updates?.includes(conflict.id)) rejected = true;
            return result;
        });
        let release!: () => void;
        let arrived!: () => void;
        const gate = new Promise<void>(resolve => { release = resolve; });
        const started = new Promise<void>(resolve => { arrived = resolve; });
        try {
            replace(editor, "island", "island safely");
            expect(await note.flush()).toBe(false);
            replace(editor, "pirate", "pirate captain");
            store.resolve({ conflict: conflict.id, choice: "theirs", author: "other" });
            let gated = false;
            beforeConflicts(async () => {
                if (rejected && !gated) { gated = true; arrived(); await gate; }
            });
            const saving = note.flush();
            await started;
            expect(rejected).toBe(true);
            replace(editor, "pirate captain", "pirate captain brave");
            replace(editor, "island", "lagoon");
            note.leave();
            await (note as unknown as { saver: SaveLoop }).saver.waitForPending();
            release();
            await saving;
            note.resume();
            await settle();
            await note.flush();
            const durable = () => [store.read(id)!.text, ...["open", "resolved"].flatMap(state =>
                store.conflicts(id, { state: state as "open" | "resolved" }).conflicts.flatMap(row => [row.mine, row.kept]))].join("\n");
            const visible = [editor.state.doc.toString(), note.element.textContent, durable()].join("\n");
            for (const words of ["pirate captain brave", "lagoon safely"]) expect(visible).toContain(words);
            const returned = await reopen();
            const reopened = [returned.editor.state.doc.toString(), returned.note.element.textContent, durable()].join("\n");
            for (const words of ["pirate captain brave", "lagoon safely"]) expect(reopened).toContain(words);
        } finally { release(); }
    });
});

test("@core offline replay forgets a conflict resolved before metadata refresh", async () => {
    await withPage(async ({ store, id, note, editor, intercept, beforeSave, beforeConflicts }) => {
        const state = note as unknown as { knownConflictIds: Set<number>; rows: Map<number, unknown> };
        let lose = true;
        let replayConflict: number | undefined;
        let saveCount = 0;
        let conflictPages = 0;
        let release!: () => void;
        let arrived!: () => void;
        const gate = new Promise<void>(resolve => { release = resolve; });
        const started = new Promise<void>(resolve => { arrived = resolve; });
        beforeConflicts(async () => { conflictPages++; });
        beforeSave(async () => {
            if (++saveCount === 1) throw new NotesOfflineError();
            if (saveCount === 3) { arrived(); await gate; }
        });
        intercept(async result => {
            if (lose && result.conflicts.length > 0) {
                lose = false;
                replayConflict = result.conflicts[0]!.id;
            }
            return result;
        });
        try {
            replace(editor, "crow", "pirate");
            expect(await note.flush()).toBe(false);
            store.save({ id, baseRev: 1, text: "raven\n\nship sails toward island\n", author: "other" });
            const saving = note.flush();
            await started;
            expect(replayConflict).toBeDefined();
            const conflict = replayConflict!;
            expect(state.knownConflictIds.has(conflict)).toBe(true);
            expect(state.rows.has(conflict)).toBe(false);
            expect(store.conflicts(id, { state: "open" }).conflicts.map(row => row.id)).toContain(conflict);
            store.resolve({ conflict, choice: "theirs", author: "other" });
            expect(store.conflicts(id, { state: "open" }).conflicts.map(row => row.id)).not.toContain(conflict);
            expect(store.conflicts(id, { state: "resolved" }).conflicts.find(row => row.id === conflict)?.mine).toContain("pirate");
            release();
            expect(await saving).toBe(true);
            await settle();
            expect(conflictPages).toBeGreaterThan(0);
            const stillTracked = state.knownConflictIds.has(conflict);
            const pagesAfterRefresh = conflictPages;
            replace(editor, "island", "lagoon");
            expect(await note.flush()).toBe(true);
            await settle();
            expect(conflictPages).toBe(pagesAfterRefresh);
            expect(stillTracked).toBe(false);
            expect(store.read(id)!.text).toContain("lagoon");
        } finally { release(); }
    });
});

test("@core delayed save reply cannot overwrite a newer leave save", async () => {
    await withPage(async ({ store, id, note, editor, intercept }) => {
        let release!: () => void;
        let arrived!: () => void;
        const gate = new Promise<void>(resolve => { release = resolve; });
        const started = new Promise<void>(resolve => { arrived = resolve; });
        let first = true;
        intercept(async result => {
            if (first) { first = false; arrived(); await gate; }
            return result;
        });
        try {
            replace(editor, "island", "island safely");
            const saving = note.flush();
            await started;
            replace(editor, "island", "lagoon");
            note.leave();
            await settle();
            expect(store.read(id)!.text).toContain("lagoon safely");
            release();
            await saving;
            await (note as unknown as { saver: SaveLoop }).saver.waitForPending();
            note.resume();
            await settle();
            expect(editor.state.doc.toString()).toContain("lagoon safely");
            expect(store.read(id)!.text).toContain("lagoon safely");
        } finally { release(); }
    });
});
