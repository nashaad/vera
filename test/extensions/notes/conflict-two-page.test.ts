import { expect, test } from "bun:test";
import { EditorView } from "@codemirror/view";
import { redo, undo } from "@codemirror/commands";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { NotesApiError, type LeavingSave, type NotesApi } from "../../../extensions/notes/browser/api.ts";
import { placeConflict } from "../../../extensions/notes/browser/conflict-placement.ts";
import { UntrackedConflictError } from "../../../extensions/notes/browser/conflict-buffer.ts";
import { prepareConflictSave } from "../../../extensions/notes/browser/conflict-save.ts";
import { NoteView } from "../../../extensions/notes/browser/note-view.ts";
import { NotesStore } from "../../../extensions/notes/store.ts";
import type { ConflictChoice, NoteConflictUpdate, NoteSaveEditor, SaveNoteResult } from "../../../extensions/notes/types.ts";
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
        await settle();
    }
}

async function settle(): Promise<void> {
    for (let i = 0; i < 100; i++) await Promise.resolve();
}

interface Page {
    note: NoteView;
    editor: EditorView;
    clock: Clock;
    conflictCalls: number;
    headCalls: number;
    updates: NoteConflictUpdate[][];
    results: SaveNoteResult[];
    gate: (() => Promise<void>) | undefined;
    replyGate: (() => Promise<void>) | undefined;
    resolveGate: (() => Promise<void>) | undefined;
    resolveError: string | undefined;
    readError: string | undefined;
    conflictGate: (() => Promise<void>) | undefined;
    conflictFailure: number | undefined;
    paginateConflicts: boolean;
    reads: number;
}

async function withPages(run: (context: {
    store: NotesStore; id: string; a: Page; b: Page; reopen: (page: Page) => void;
}) => Promise<void>): Promise<void> {
    const restoreDOM = installDOM();
    const root = mkdtempSync(join(tmpdir(), "notes-two-page-"));
    const store = NotesStore.open(join(root, "notes.db"));
    const created = store.create({ title: "Chart", text: "crow\n", author: "person" });
    const pages: Page[] = [];
    const open = (page: Page) => {
        const current = store.read(created.id)!;
        const initialConflicts = store.conflicts(created.id, { state: "open" }).conflicts.map(conflict => ({
            conflict, placement: placeConflict(conflict, store.revision(created.id, conflict.rev), current.text),
        }));
        const save = async (updates: readonly NoteConflictUpdate[], request: () => SaveNoteResult) => {
            page.updates.push([...updates]);
            if (updates.length > 0 && page.gate) await page.gate();
            const result = request();
            page.results.push(result);
            if (page.replyGate) await page.replyGate();
            return result;
        };
        const api = {
            head: async (id: string) => { page.headCalls++; return store.headState(id); },
            changes: async (id: string, from: number) => store.changes(id, from),
            revision: async (id: string, rev: number) => ({ text: store.revision(id, rev) }),
            save: async (id: string, baseRev: number, text: string, updates: readonly NoteConflictUpdate[], editor: NoteSaveEditor) =>
                save(updates, () => store.save({ id, baseRev, text, author: "person", conflictUpdates: updates, editor })),
            saveLeaving: async (id: string, baseRev: number, leaving: LeavingSave, updates: readonly NoteConflictUpdate[], editor: NoteSaveEditor) =>
                save(updates, () => store.save({ id, baseRev, ...leaving, author: "person", conflictUpdates: updates, editor })),
            conflicts: async (id: string, state: "open" | "resolved" = "open", before?: number) => {
                page.conflictCalls++;
                if (page.conflictGate) await page.conflictGate();
                if (page.conflictFailure === page.conflictCalls) throw new Error("page failed");
                const result = store.conflicts(id, { state, before, limit: 50 });
                if (page.paginateConflicts && state === "open") {
                    const rows = result.conflicts.filter(row => before === undefined || row.id < before).sort((left, right) => right.id - left.id);
                    const conflicts = rows.slice(0, 50);
                    return { conflicts, next_before: rows.length > 50 ? conflicts.at(-1)!.id : null };
                }
                return { conflicts: result.conflicts, next_before: result.nextBefore };
            },
            resolve: async (conflict: number, choice: ConflictChoice, text?: string) => {
                if (page.resolveGate) await page.resolveGate();
                if (page.resolveError) throw new NotesApiError(page.resolveError, page.resolveError);
                try {
                    return store.resolve({ conflict, choice, text, author: "person" });
                } catch (error) {
                    if (error instanceof Error && "code" in error) {
                        const current = "currentText" in error ? String(error.currentText) : undefined;
                        throw new NotesApiError(error.message, String(error.code), current);
                    }
                    throw error;
                }
            },
            backlinks: async () => ({ backlinks: [], next_cursor: null }),
            read: async (id: string) => {
                page.reads++;
                if (page.readError) throw new Error(page.readError);
                const current = store.read(id)!;
                return { rev: current.headRev, title: current.title, text: current.text };
            },
            imageUrl: () => "https://example.test/image",
        } as unknown as NotesApi;
        page.note = new NoteView(api, created.id, { title: current.title, text: current.text, rev: current.headRev }, () => {}, new FakeDesktop(), { pollTiming: page.clock, initialConflicts });
        document.body.append(page.note.element);
        const editor = EditorView.findFromDOM(page.note.element.querySelector(".cm-editor")!);
        if (!editor) throw new Error("Editor not found");
        page.editor = editor;
    };
    const makePage = () => {
        const page = { clock: new Clock(), headCalls: 0, conflictCalls: 0, reads: 0, updates: [], results: [], gate: undefined } as unknown as Page;
        pages.push(page);
        open(page);
        return page;
    };
    const reopen = (page: Page) => {
        page.note.destroy();
        page.note.element.remove();
        open(page);
    };
    try {
        const a = makePage();
        const b = makePage();
        await run({ store, id: created.id, a, b, reopen });
    } finally {
        for (const page of pages) {
            page.note.destroy();
            page.note.element.remove();
        }
        store.close();
        rmSync(root, { recursive: true, force: true });
        restoreDOM();
    }
}

function replace(page: Page, before: string, after: string): void {
    const from = page.editor.state.doc.toString().indexOf(before);
    expect(from).toBeGreaterThanOrEqual(0);
    page.editor.dispatch({ changes: { from, to: from + before.length, insert: after } });
}

async function choose(page: Page, label: string): Promise<void> {
    const button = Array.from(page.note.element.querySelectorAll<HTMLButtonElement>(".notes-conflict-box button"))
        .find(item => item.textContent === label);
    expect(button).toBeDefined();
    expect(button!.disabled).toBe(false);
    button!.click();
    await settle();
}

function boxes(page: Page): number {
    return page.note.element.querySelectorAll(".notes-conflict-box").length;
}

async function makeConflict(a: Page, b: Page, reopen: (page: Page) => void): Promise<void> {
    replace(b, "crow", "pirate");
    replace(a, "crow", "raven");
    expect(await a.note.flush()).toBe(true);
    await b.clock.tick();
    expect(boxes(b)).toBe(1);
    expect(await b.note.flush()).toBe(true);
    reopen(a);
    await settle();
    expect(boxes(a)).toBe(1);
}

test("polling without boxes does not fetch conflicts created elsewhere", async () => {
    await withPages(async ({ store, id, a, b }) => {
        await b.clock.tick();
        expect(boxes(b)).toBe(0);
        const calls = b.conflictCalls;
        expect(calls).toBe(0);
        const heads = b.headCalls;
        replace(a, "crow", "raven");
        expect(await a.note.flush()).toBe(true);
        const result = store.save({ id, baseRev: 1, text: "pirate\n", author: "person" });
        expect(result.conflicts).toHaveLength(1);
        for (let index = 0; index < 4; index++) await b.clock.tick();
        expect(b.headCalls - heads).toBeGreaterThanOrEqual(3);
        expect(b.conflictCalls).toBe(calls);
        expect(boxes(b)).toBe(0);
        expect(b.editor.state.doc.toString()).toBe("raven\n");
    });
});

interface ConflictInternals {
    rows: Map<number, unknown>;
    conflicts: { replace: (rows: never[]) => void };
    refreshConflictMetadata: () => Promise<boolean>;
}

test("refresh restores known rows but ignores conflicts opened on another page across pages", async () => {
    await withPages(async ({ store, id, a, b, reopen }) => {
        await makeConflict(a, b, reopen);
        const known = store.conflicts(id, { state: "open" }).conflicts[0]!;
        const internals = b.note as unknown as ConflictInternals;
        internals.rows.delete(known.id);
        internals.conflicts.replace([]);
        for (let index = 0; index < 60; index++) {
            store.save({ id, baseRev: 1, text: `remote ${index}\n`, author: "person" });
        }
        b.paginateConflicts = true;
        const calls = b.conflictCalls;
        expect(await internals.refreshConflictMetadata()).toBe(true);
        await settle();
        expect(b.conflictCalls - calls).toBeGreaterThan(1);
        expect([...internals.rows.keys()]).toEqual([known.id]);
        expect(boxes(b)).toBe(1);
        store.resolve({ conflict: known.id, choice: "theirs", author: "person" });
        expect(await internals.refreshConflictMetadata()).toBe(true);
        await settle();
        expect(boxes(b)).toBe(0);
    });
});

test("incomplete and raced conflict refreshes do not remove known rows", async () => {
    await withPages(async ({ store, id, a, b, reopen }) => {
        await makeConflict(a, b, reopen);
        for (let index = 0; index < 60; index++) {
            store.save({ id, baseRev: 1, text: `remote ${index}\n`, author: "person" });
        }
        const internals = b.note as unknown as ConflictInternals;
        b.paginateConflicts = true;
        b.conflictFailure = b.conflictCalls + 2;
        expect(await internals.refreshConflictMetadata()).toBe(false);
        expect(boxes(b)).toBe(1);
        b.conflictFailure = undefined;
        let release: (() => void) | undefined;
        const gate = new Promise<void>(resolve => { release = resolve; });
        b.conflictGate = () => gate;
        try {
            const refresh = internals.refreshConflictMetadata();
            await settle();
            replace(b, "pirate", "pirate captain");
            b.conflictGate = undefined;
            release!();
            expect(await refresh).toBe(false);
            expect(boxes(b)).toBe(1);
        } finally { release?.(); }
    });
});

for (const code of ["conflict_already_resolved", "conflict_not_found"] as const) {
    test(`choosing a ${code} conflict rereads the note and reports resolution`, async () => {
        await withPages(async ({ store, id, a, b, reopen }) => {
            await makeConflict(a, b, reopen);
            const conflict = store.conflicts(id, { state: "open" }).conflicts[0]!;
            store.resolve({ conflict: conflict.id, choice: "mine", author: "person" });
            b.resolveError = code;
            const reads = b.reads;
            await choose(b, "Keep theirs");
            expect(b.reads).toBe(reads + 1);
            expect(boxes(b)).toBe(0);
            expect(b.editor.state.doc.toString()).toBe("pirate\n");
            expect(b.note.element.textContent).toContain("This conflict was already resolved.");
            expect(b.note.element.textContent).not.toContain(code);
        });
    });
}

for (const code of ["conflict_already_resolved", "conflict_not_found"] as const) {
    test(`a failed reread after ${code} keeps the resolution notice`, async () => {
        await withPages(async ({ a, b, reopen }) => {
            await makeConflict(a, b, reopen);
            b.resolveError = code;
            b.readError = "Connection unavailable.";
            await choose(b, "Keep theirs");
            expect(boxes(b)).toBe(0);
            expect(b.note.element.textContent).toContain("This conflict was already resolved. Could not refresh the note: Connection unavailable.");
            expect(b.note.element.textContent).not.toContain(code);
        });
    });
}

test("other resolution errors retain the conflict and existing error handling", async () => {
    await withPages(async ({ a, b, reopen }) => {
        await makeConflict(a, b, reopen);
        b.resolveError = "other_failure";
        const reads = b.reads;
        await choose(b, "Keep theirs");
        expect(b.reads).toBe(reads);
        expect(boxes(b)).toBe(1);
        expect(b.note.element.textContent).toContain("other_failure");
    });
});

test("loaded conflict paragraph edits save without overwriting its draft", async () => {
    await withPages(async ({ store, id, a, b, reopen }) => {
        await makeConflict(a, b, reopen);
        reopen(b);
        await settle();
        const count = b.updates.length;
        replace(b, "raven", "captain raven");
        expect(await b.note.flush()).toBe(true);
        expect(b.updates.slice(count).flat()).toEqual([]);
        expect(store.read(id)!.text).toBe("captain raven\n");
        expect(store.conflicts(id, { state: "open" }).conflicts[0]!.mine).toBe("pirate");
        reopen(b);
        await settle();
        expect(b.editor.state.doc.toString()).toBe("captain raven\n");
        expect(b.note.element.querySelector(".notes-conflict-box")?.textContent).toContain("pirate");
        await choose(b, "Use mine");
        expect(b.note.element.querySelector(".notes-conflict-refusal")?.textContent).toContain("changed");
        expect(b.note.element.querySelector(".notes-conflict-box")?.textContent).toContain("captain raven");
        await choose(b, "Keep theirs");
        expect(boxes(b)).toBe(0);
        expect(store.read(id)!.text).toBe("captain raven\n");
        reopen(b);
        expect(boxes(b)).toBe(0);
    });
});

test("@core a refused conflict becomes available after the stored paragraph is restored", async () => {
    await withPages(async ({ store, id, a, b, reopen }) => {
        await makeConflict(a, b, reopen);
        reopen(b);
        replace(b, "raven", "captain raven");
        expect(await b.note.flush()).toBe(true);
        await choose(b, "Use mine");
        for (const label of ["Use mine", "Use suggested", "Edit"]) {
            const button = Array.from(b.note.element.querySelectorAll<HTMLButtonElement>(".notes-conflict-box button"))
                .find(item => item.textContent === label)!;
            expect(button.disabled).toBe(true);
        }
        const head = store.read(id)!;
        store.save({ id, baseRev: head.headRev, text: head.text.replace("captain raven", "raven"), author: "person" });
        await b.clock.tick();
        await settle();
        expect(b.note.element.querySelector(".notes-conflict-refusal")).toBeNull();
        await choose(b, "Use mine");
        expect(store.read(id)!.text).toBe("pirate\n");
    });
});

for (const choice of ["Keep theirs", "Use mine"] as const) {
    test(`other page follows ${choice} on polling and reload`, async () => {
        await withPages(async ({ store, id, a, b, reopen }) => {
            await makeConflict(a, b, reopen);
            await b.clock.tick();
            const calls = b.conflictCalls;
            await b.clock.tick();
            await b.clock.tick();
            expect(b.conflictCalls).toBe(calls);
            const rev = store.head(id);
            await choose(a, choice);
            if (choice === "Keep theirs") expect(store.head(id)).toBe(rev);
            else expect(store.head(id)).toBeGreaterThan(rev);
            await b.clock.tick();
            await b.clock.tick();
            expect(boxes(b)).toBe(0);
            const text = choice === "Keep theirs" ? "raven\n" : "pirate\n";
            expect(b.editor.state.doc.toString()).toBe(text);
            expect(store.read(id)!.text).toBe(text);
            reopen(b);
            expect(boxes(b)).toBe(0);
            expect(b.editor.state.doc.toString()).toBe(text);
        });
    });
}

test("polling reconciles more than 50 open conflicts from the store", async () => {
    await withPages(async ({ store, id, a, b, reopen }) => {
        replace(a, "crow", "raven");
        expect(await a.note.flush()).toBe(true);
        for (let index = 0; index < 60; index++) {
            store.save({ id, baseRev: 1, text: `draft ${index}\n`, author: "person" });
        }
        expect(store.conflicts(id, { state: "open" }).conflicts).toHaveLength(60);
        reopen(b);
        await settle();
        expect(boxes(b)).toBe(60);
        await b.clock.tick();
        expect(boxes(b)).toBe(60);
        const oldest = store.conflicts(id, { state: "open" }).conflicts.at(-1)!;
        store.resolve({ conflict: oldest.id, choice: "theirs", author: "person" });
        await b.clock.tick();
        await b.clock.tick();
        expect(boxes(b)).toBe(59);
        expect(store.conflicts(id, { state: "open" }).conflicts).toHaveLength(59);
    });
});

test("polling a remote resolution preserves newer conflict words", async () => {
    await withPages(async ({ store, id, a, b, reopen }) => {
        await makeConflict(a, b, reopen);
        replace(b, "pirate", "pirate captain");
        await choose(a, "Use mine");
        await b.clock.tick();
        await b.clock.tick();
        expect(b.editor.state.doc.toString()).toContain("pirate captain");
        await b.note.flush();
        const durable = store.read(id)!.text + store.conflicts(id, { state: "open" }).conflicts.map(row => row.mine).join("\n");
        expect(durable).toContain("pirate captain");
    });
});

test("a conflicting remote resolution makes a fresh conflict for newer words", async () => {
    await withPages(async ({ store, id, a, b, reopen }) => {
        await makeConflict(a, b, reopen);
        const conflict = store.conflicts(id, { state: "open" }).conflicts[0]!;
        replace(b, "pirate", "pirate captain");
        await choose(a, "Edit");
        const editor = a.note.element.querySelector(".notes-conflict-editor textarea") as HTMLTextAreaElement;
        editor.value = "captain raven";
        editor.dispatchEvent(new Event("input", { bubbles: true }));
        await choose(a, "Apply");
        expect(store.read(id)!.text).toBe("captain raven\n");
        await b.clock.tick();
        await b.clock.tick();
        expect(b.editor.state.doc.toString()).toContain("pirate captain");
        expect(await b.note.flush()).toBe(true);
        const rows = store.conflicts(id, { state: "open" }).conflicts;
        expect(rows).toHaveLength(1);
        expect(rows[0]!.id).not.toBe(conflict.id);
        expect(rows[0]!.mine).toBe("pirate captain");
        expect(rows[0]!.kept).toBe("captain raven");
        expect(store.read(id)!.text).toBe("captain raven\n");
    });
});

test("editing a conflict box stays recoverable when another page resolves it", async () => {
    await withPages(async ({ store, id, a, b, reopen }) => {
        await makeConflict(a, b, reopen);
        await choose(b, "Edit");
        const editor = b.note.element.querySelector(".notes-conflict-editor textarea") as HTMLTextAreaElement;
        editor.value = "privateer aboard";
        editor.dispatchEvent(new Event("input", { bubbles: true }));
        await choose(a, "Keep theirs");
        await b.clock.tick();
        await b.clock.tick();
        expect(b.editor.state.doc.toString()).toBe("privateer aboard\n");
        expect(await b.note.flush()).toBe(true);
        expect(store.read(id)!.text).toBe("privateer aboard\n");
        expect(b.note.element.querySelector(".notes-conflict-box")).toBeNull();
    });
});

test("a resolution rejected after another page closes it retains edited words", async () => {
    let release: (() => void) | undefined;
    const gate = new Promise<void>(resolve => { release = resolve; });
    try {
        await withPages(async ({ store, id, a, b, reopen }) => {
            await makeConflict(a, b, reopen);
            await choose(b, "Edit");
            const editor = b.note.element.querySelector(".notes-conflict-editor textarea") as HTMLTextAreaElement;
            editor.value = "privateer aboard";
            editor.dispatchEvent(new Event("input", { bubbles: true }));
            b.resolveGate = () => gate;
            await choose(b, "Apply");
            await choose(a, "Keep theirs");
            b.resolveGate = undefined;
            release!();
            await settle();
            expect(b.editor.state.doc.toString()).toContain("privateer aboard");
            expect(await b.note.flush()).toBe(true);
            const durable = store.read(id)!.text + store.conflicts(id, { state: "open" }).conflicts.map(row => row.mine).join("\n");
            expect(durable).toContain("privateer aboard");
            expect(boxes(b)).toBe(0);
        });
    } finally { release?.(); }
});

test("rejected fold restores both known boxes without adding a remote conflict", async () => {
    let release: (() => void) | undefined;
    const gate = new Promise<void>(resolve => { release = resolve; });
    try {
        await withPages(async ({ store, id, a, b, reopen }) => {
            store.save({ id, baseRev: 1, text: "one\nbetween\ntwo\n", author: "person" });
            reopen(a);
            reopen(b);
            replace(a, "one", "kept one");
            replace(a, "two", "kept two");
            replace(b, "one", "draft one");
            replace(b, "two", "draft two");
            expect(await a.note.flush()).toBe(true);
            await b.clock.tick();
            expect(boxes(b)).toBe(2);
            expect(await b.note.flush()).toBe(true);
            const initial = store.conflicts(id, { state: "open" }).conflicts;
            expect(initial).toHaveLength(2);
            const first = initial.find(row => row.mine === "draft one")!;
            const second = initial.find(row => row.mine === "draft two")!;
            expect(first).toBeDefined();
            expect(second).toBeDefined();
            replace(b, "draft one\nbetween\ndraft two", "joined pirate draft");
            await settle();
            expect(boxes(b)).toBe(1);
            b.gate = () => gate;
            const saving = b.note.flush();
            await settle();
            expect(b.updates.at(-1)).toEqual([{ id: first.id, mine: "joined pirate draft", foldIds: [second.id], deferMine: undefined }]);
            const head = store.read(id)!;
            store.save({ id, baseRev: head.headRev, text: head.text.replace("kept two", "changed two"), author: "person" });
            const remote = store.save({ id, baseRev: 2, text: "remote one\nbetween\nremote two\n", author: "person" });
            expect(remote.conflicts.length).toBeGreaterThan(0);
            b.gate = undefined;
            release!();
            await saving;
            await settle();
            expect(b.results.some(result => result.rejected_conflict_updates?.includes(first.id))).toBe(true);
            const open = store.conflicts(id, { state: "open" }).conflicts;
            expect(open.find(row => row.id === first.id)?.mine).toBe("joined pirate draft");
            expect(open.find(row => row.id === second.id)?.mine).toBe("draft two");
            expect(boxes(b)).toBe(2);
            expect(new Set((b.note as unknown as ConflictInternals).rows.keys())).toEqual(new Set([first.id, second.id]));
            const rendered = b.note.element.querySelectorAll(".notes-conflict-box");
            expect(Array.from(rendered, box => box.textContent).join("\n")).toContain("joined pirate draft");
            expect(Array.from(rendered, box => box.textContent).join("\n")).toContain("draft two");
            expect(Array.from(rendered, box => box.textContent).join("\n")).not.toContain("remote one");
        });
    } finally { release?.(); }
});

test("rejected in-flight conflict update preserves later words", async () => {
    let release: (() => void) | undefined;
    const gate = new Promise<void>(resolve => { release = resolve; });
    try {
        await withPages(async ({ store, id, a, b, reopen }) => {
            await makeConflict(a, b, reopen);
            replace(b, "pirate", "pirate captain");
            b.gate = () => gate;
            const saving = b.note.flush();
            await settle();
            expect(b.updates.at(-1)?.length).toBeGreaterThan(0);
            await choose(a, "Keep theirs");
            replace(b, "pirate captain", "pirate captain aboard");
            b.gate = undefined;
            release!();
            await saving;
            await settle();
            expect(b.results.some(result => (result.rejected_conflict_updates ?? []).length > 0)).toBe(true);
            expect(b.editor.state.doc.toString()).toContain("pirate captain aboard");
            await b.note.flush();
            const durable = store.read(id)!.text + store.conflicts(id, { state: "open" }).conflicts.map(row => row.mine).join("\n");
            expect(durable).toContain("pirate captain aboard");
        });
    } finally {
        release?.();
    }
});

test("@core save rebasing keeps insertions outside new CRLF and surrogate pairs", () => {
    for (const { base, saved, from, expected } of [
        { base: "one\ntwo", saved: "one\r\ntwo", from: 3, expected: "one!\r\ntwo" },
        { base: "one\ntwo", saved: "one\r\ntwo", from: 4, expected: "one\r\n!two" },
        { base: "a🦉b", saved: "a🦜b", from: 1, expected: "a!🦜b" },
        { base: "a🦉b", saved: "a🦜b", from: 3, expected: "a🦜!b" },
    ]) {
        const current = base.slice(0, from) + "!" + base.slice(from);
        const result = prepareConflictSave(base, saved, current, { text: base, conflicts: [] }, [], { from, to: from, insert: "!" });
        expect(result).toEqual({ text: expected, conflicts: [] });
    }
});

test("@core save rebasing rejects ambiguous insertions inside text pairs", () => {
    for (const { base, saved, from } of [
        { base: "a🦉b", saved: "a🦜b", from: 2 },
        { base: "one\r\ntwo", saved: "one\ntwo", from: 4 },
    ]) {
        const current = base.slice(0, from) + "!" + base.slice(from);
        expect(() => prepareConflictSave(base, saved, current, { text: base, conflicts: [] }, [], { from, to: from, insert: "!" }))
            .toThrow(UntrackedConflictError);
    }
});

test("@core a CRLF conflict save keeps an in-flight insertion undoable", async () => {
    let release: (() => void) | undefined;
    const gate = new Promise<void>(resolve => { release = resolve; });
    try {
        await withPages(async ({ store, id, a, b, reopen }) => {
            const paragraph = "Para6 the crow keeps watch number 6.";
            const base = `Before\r\n\r\n${paragraph}\r\n\r\ncontested\r\n\r\nAfter\r\n`;
            store.save({ id, baseRev: store.read(id)!.headRev, text: base, author: "person" });
            reopen(a);
            reopen(b);
            await settle();
            replace(a, paragraph, `${paragraph} b6z `);
            replace(a, "contested", "head");
            expect(await a.note.flush()).toBe(true);
            replace(b, "contested", "draft");
            b.replyGate = () => gate;
            const saving = b.note.flush();
            await settle();
            expect(b.results.at(-1)?.conflicts).toHaveLength(1);
            const start = b.editor.state.doc.toString().indexOf(paragraph);
            expect(start).toBeGreaterThanOrEqual(0);
            b.editor.dispatch({ changes: { from: start + paragraph.length, insert: " d13z " } });
            b.replyGate = undefined;
            release!();
            expect(await saving).toBe(true);
            await settle();
            const visible = b.editor.state.doc.toString();
            expect(visible).toContain("b6z");
            expect(visible).toContain("d13z");
            expect(undo(b.editor)).toBe(true);
            expect(b.editor.state.doc.toString()).not.toContain("d13z");
            expect(b.editor.state.doc.toString()).toContain("b6z");
            expect(redo(b.editor)).toBe(true);
            expect(b.editor.state.doc.toString()).toBe(visible);
            expect(await b.note.flush()).toBe(true);
            const stored = store.read(id)!.text;
            expect(stored).toContain("b6z");
            expect(stored).toContain("d13z");
            expect(stored.replace(/\r\n/g, "")).not.toContain("\n");
            await choose(b, "Use mine");
            expect(store.read(id)!.text).toContain("d13z");
            expect(store.read(id)!.text).toContain("b6z");
        });
    } finally {
        release?.();
    }
});

test("an insertion inside remotely replaced text pauses with a copyable draft", async () => {
    let release: (() => void) | undefined;
    const gate = new Promise<void>(resolve => { release = resolve; });
    try {
        await withPages(async ({ store, id, a, b }) => {
            replace(a, "crow", "Before\n\ncrow\n\nSpacer\n\ncontested\n\nAfter");
            expect(await a.note.flush()).toBe(true);
            await b.clock.tick();
            replace(a, "crow", "parrot");
            replace(a, "contested", "head");
            expect(await a.note.flush()).toBe(true);
            replace(b, "contested", "draft");
            b.replyGate = () => gate;
            const saving = b.note.flush();
            await settle();
            expect(b.results.at(-1)?.conflicts).toHaveLength(1);
            const offset = b.editor.state.doc.toString().indexOf("crow") + 2;
            expect(offset).toBeGreaterThan(1);
            b.editor.dispatch({ changes: { from: offset, insert: "!" } });
            const draft = b.editor.state.doc.toString();
            b.replyGate = undefined;
            release!();
            expect(await saving).toBe(false);
            await settle();
            expect(b.note.element.querySelector(".notes-status")?.textContent).toBe("Saving and live updates paused. Copy your draft before reopening this note.");
            expect(b.editor.state.doc.toString()).toBe(draft);
            expect(store.read(id)!.text).toContain("parrot");
            b.editor.focus();
            b.editor.dispatch({ selection: { anchor: 0, head: b.editor.state.doc.length } });
            await settle();
            expect(b.note.contextItem()?.text).toBe(draft);
            let copied = "";
            const event = new Event("copy", { bubbles: true, cancelable: true });
            Object.defineProperty(event, "clipboardData", { value: {
                clearData() {},
                setData(type: string, text: string) { if (type === "text/plain") copied = text; },
            } });
            b.editor.contentDOM.dispatchEvent(event);
            expect(copied).toBe(draft);
        });
    } finally {
        release?.();
    }
});

test("@core splitting a paragraph during a conflicting save keeps a remote paragraph outside the split", async () => {
    let release: (() => void) | undefined;
    const gate = new Promise<void>(resolve => { release = resolve; });
    try {
        await withPages(async ({ store, id, a, b }) => {
            const paragraph = " d1z Para12 the crow keeps watch number 12.";
            replace(a, "crow", `Before\n\n${paragraph}\n\nSpacer\n\ncontested\n\nAfter`);
            expect(await a.note.flush()).toBe(true);
            await b.clock.tick();
            replace(a, paragraph, `${paragraph}\n\n b7z `);
            replace(a, "contested", "head");
            expect(await a.note.flush()).toBe(true);
            replace(b, "contested", "draft");
            b.replyGate = () => gate;
            const saving = b.note.flush();
            await settle();
            expect(b.results.at(-1)?.conflicts).toHaveLength(1);
            const offset = b.editor.state.doc.toString().indexOf("keeps") + 1;
            expect(offset).toBeGreaterThanOrEqual(0);
            b.editor.dispatch({ changes: { from: offset, insert: "\n\n" } });
            b.replyGate = undefined;
            release!();
            expect(await saving).toBe(true);
            await settle();
            const expected = " d1z Para12 the crow k\n\neeps watch number 12.\n\n b7z ";
            expect(b.editor.state.doc.toString()).toContain(expected);
            expect(store.read(id)!.text).toContain(expected);
            expect(boxes(b)).toBe(1);
            await choose(b, "Use mine");
            expect(store.read(id)!.text).toContain(expected);
        });
    } finally {
        release?.();
    }
});

for (const choice of ["Keep theirs", "Use mine"] as const) {
    test(`@core typing inside a new conflict saves its draft before ${choice}`, async () => {
        let release: (() => void) | undefined;
        const gate = new Promise<void>(resolve => { release = resolve; });
        try {
            await withPages(async ({ store, id, a, b, reopen }) => {
                replace(a, "crow", "Before\n\ncontested\n\nAfter");
                expect(await a.note.flush()).toBe(true);
                await b.clock.tick();
                replace(a, "Before", "Before remote");
                replace(a, "contested", "head");
                expect(await a.note.flush()).toBe(true);
                replace(b, "contested", "draft");
                b.replyGate = () => gate;
                const saving = b.note.flush();
                await settle();
                expect(b.results.at(-1)?.conflicts).toHaveLength(1);
                const offset = b.editor.state.doc.toString().indexOf("draft") + 2;
                expect(offset).toBeGreaterThan(1);
                b.editor.dispatch({ changes: { from: offset, insert: "++" } });
                b.replyGate = undefined;
                release!();
                expect(await saving).toBe(true);
                await settle();
                expect(boxes(b)).toBe(1);
                expect(b.editor.state.doc.toString()).toContain("dr++aft");
                expect(store.conflicts(id, { state: "open" }).conflicts[0]?.mine).toBe("dr++aft");
                await choose(b, choice);
                const resolved = store.read(id)!.text;
                expect(resolved).toContain(choice === "Use mine" ? "dr++aft" : "head");
                expect(resolved).toContain("Before remote");
                reopen(b);
                expect(b.editor.state.doc.toString()).toBe(resolved);
            });
        } finally {
            release?.();
        }
    });
}

for (const boundary of ["start", "end"] as const) {
    for (const choice of ["Keep theirs", "Use mine"] as const) {
        test(`@core text inserted at a new conflict ${boundary} stays outside it after ${choice}`, async () => {
            let release: (() => void) | undefined;
            const gate = new Promise<void>(resolve => { release = resolve; });
            try {
                await withPages(async ({ store, id, a, b, reopen }) => {
                    replace(a, "crow", "Before\n\ncontested\n\nAfter");
                    expect(await a.note.flush()).toBe(true);
                    await b.clock.tick();
                    replace(a, "Before", "Before remote");
                    replace(a, "contested", "head");
                    expect(await a.note.flush()).toBe(true);
                    replace(b, "contested", "draft");
                    b.replyGate = () => gate;
                    const saving = b.note.flush();
                    await settle();
                    expect(b.results.at(-1)?.conflicts).toHaveLength(1);
                    const start = b.editor.state.doc.toString().indexOf("draft");
                    expect(start).toBeGreaterThanOrEqual(0);
                    const offset = boundary === "start" ? start : start + "draft\n".length;
                    const insertion = boundary === "start" ? "outside before\n\n" : "\noutside after\n";
                    const marker = boundary === "start" ? "outside before" : "outside after";
                    b.editor.dispatch({ changes: { from: offset, insert: insertion } });
                    b.replyGate = undefined;
                    release!();
                    expect(await saving).toBe(true);
                    await settle();
                    expect(boxes(b)).toBe(1);
                    expect(b.editor.state.doc.toString()).toContain(marker);
                    expect(store.read(id)!.text).toContain(marker);
                    expect(store.conflicts(id, { state: "open" }).conflicts[0]?.mine).toBe("draft");
                    await choose(b, choice);
                    const resolved = store.read(id)!.text;
                    expect(resolved).toContain(marker);
                    expect(resolved.match(/outside (before|after)/g)).toHaveLength(1);
                    expect(resolved).toContain(choice === "Use mine" ? "draft" : "head");
                    reopen(b);
                    expect(b.editor.state.doc.toString()).toBe(resolved);
                });
            } finally {
                release?.();
            }
        });

        test(`@core typing at paragraph ${boundary} while a conflicting save returns preserves both edits and ${choice}`, async () => {
            let release: (() => void) | undefined;
            const gate = new Promise<void>(resolve => { release = resolve; });
            try {
                await withPages(async ({ store, id, a, b, reopen }) => {
                    const paragraph = "Para6 the crow keeps watch number 6.";
                    replace(a, "crow", `Before\n\n${paragraph}\n\ncontested\n\nAfter`);
                    expect(await a.note.flush()).toBe(true);
                    await b.clock.tick();
                    replace(a, paragraph, `${paragraph} b6z `);
                    replace(a, "contested", "head");
                    expect(await a.note.flush()).toBe(true);
                    replace(b, "contested", "draft");
                    b.replyGate = () => gate;
                    const saving = b.note.flush();
                    await settle();
                    expect(b.results.at(-1)?.conflicts).toHaveLength(1);
                    const start = b.editor.state.doc.toString().indexOf(paragraph);
                    expect(start).toBeGreaterThanOrEqual(0);
                    b.editor.dispatch({ changes: { from: start + (boundary === "start" ? 0 : paragraph.length), insert: " d13z " } });
                    b.replyGate = undefined;
                    release!();
                    expect(await saving).toBe(true);
                    await settle();
                    const visible = b.editor.state.doc.toString();
                    expect(visible).toContain("d13z");
                    expect(visible).toContain("b6z");
                    expect(visible.match(/d13z/g)).toHaveLength(1);
                    expect(visible.match(/b6z/g)).toHaveLength(1);
                    expect(boxes(b)).toBe(1);
                    expect(undo(b.editor)).toBe(true);
                    expect(b.editor.state.doc.toString()).not.toContain("d13z");
                    expect(b.editor.state.doc.toString()).toContain("b6z");
                    expect(redo(b.editor)).toBe(true);
                    expect(b.editor.state.doc.toString()).toBe(visible);
                    expect(await b.note.flush()).toBe(true);
                    const stored = store.read(id)!.text;
                    expect(stored).toContain("d13z");
                    expect(stored).toContain("b6z");
                    expect(stored.match(/d13z/g)).toHaveLength(1);
                    expect(stored.match(/b6z/g)).toHaveLength(1);
                    expect(store.conflicts(id, { state: "open" }).conflicts[0]?.mine).toBe("draft");
                    await choose(b, choice);
                    expect(boxes(b)).toBe(0);
                    const resolved = store.read(id)!.text;
                    expect(resolved).toContain("d13z");
                    expect(resolved).toContain("b6z");
                    expect(resolved).toContain(choice === "Use mine" ? "draft" : "head");
                    reopen(b);
                    expect(b.editor.state.doc.toString()).toBe(resolved);
                });
            } finally {
                release?.();
            }
        });
    }
}
