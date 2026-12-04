import { describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { NotesStore } from "../../../extensions/notes/store.ts";
import { SaveLoop, type SaveBuffer, type SaveStatus } from "../../../extensions/notes/browser/save-loop.ts";
import { OFFLINE_MESSAGE } from "../../../extensions/notes/browser/api.ts";
import type { NoteConflict, NoteConflictUpdate, NoteTextChange, SaveNoteResult } from "../../../extensions/notes/types.ts";

interface PendingSave {
    readonly rev: number;
    readonly text: string;
    readonly resolve: (result: SaveNoteResult) => void;
    readonly reject: (error: Error) => void;
}

class Clock {
    private now = 0;
    private nextId = 0;
    private readonly tasks = new Map<number, { at: number; run: () => void }>();

    set = (run: () => void, delay: number): ReturnType<typeof setTimeout> => {
        const id = ++this.nextId;
        this.tasks.set(id, { at: this.now + delay, run });
        return id as unknown as ReturnType<typeof setTimeout>;
    };

    clear = (id: ReturnType<typeof setTimeout>): void => {
        this.tasks.delete(id as unknown as number);
    };

    tick(milliseconds: number): void {
        this.now += milliseconds;
        for (const [id, task] of this.tasks) {
            if (task.at <= this.now) {
                this.tasks.delete(id);
                task.run();
            }
        }
    }
}

class Buffer implements SaveBuffer {
    constructor(public text: string) {}
    getText(): string { return this.text; }
    beginSave(): void {}
    applyPatch(patch: readonly NoteTextChange[]): void {
        for (const change of [...patch].reverse()) {
            this.text = this.text.slice(0, change.from) + change.insert + this.text.slice(change.to);
        }
    }
    endSave(): void {}
}

function success(rev: number, patch: readonly NoteTextChange[] | null = null, conflicts: readonly NoteConflict[] = []): SaveNoteResult {
    return {
        rev, merged: patch !== null, patch, conflicts, broken_links: [], broken_links_total: 0,
        ids: { aliases: [], deletedIds: [], strippedIds: [], duplicates: [] },
    };
}

function setup(buffer: SaveBuffer, initialText = buffer.getText(), blockedReason?: () => string | undefined) {
    const clock = new Clock();
    const calls: PendingSave[] = [];
    const statuses: Array<{ status: SaveStatus; message?: string }> = [];
    const notices: Array<readonly NoteConflict[]> = [];
    const loop = new SaveLoop({
        rev: 1,
        text: initialText,
        buffer,
        blockedReason,
        setTimer: clock.set,
        clearTimer: clock.clear,
        save: (rev, text) => new Promise((resolve, reject) => calls.push({ rev, text, resolve, reject })),
        onStatus: (status, message) => statuses.push({ status, message }),
        onConflicts: conflicts => notices.push(conflicts),
    });
    return { clock, calls, statuses, notices, loop };
}

async function settle(): Promise<void> {
    for (let index = 0; index < 8; index++) await Promise.resolve();
}

describe("Notes page save loop", () => {
    test("@core pagehide suppresses clean and identical in-flight saves", async () => {
        const clock = new Clock();
        const buffer = new Buffer("crow");
        const ordinary: Array<(result: SaveNoteResult) => void> = [];
        let leaving = 0;
        const loop = new SaveLoop({
            rev: 1, text: buffer.text, buffer, setTimer: clock.set, clearTimer: clock.clear,
            save: () => new Promise(resolve => ordinary.push(resolve)),
            saveLeaving: async () => { leaving++; return success(2); },
            onStatus: () => {}, onConflicts: () => {},
        });
        loop.leave();
        clock.tick(5000);
        expect(leaving).toBe(0);
        loop.resume();
        buffer.text = "crow sails";
        loop.changed();
        clock.tick(800);
        expect(ordinary).toHaveLength(1);
        loop.leave();
        loop.leave();
        expect(leaving).toBe(0);
        ordinary[0]!(success(2));
        await settle();
        clock.tick(10000);
        expect(ordinary).toHaveLength(1);
        expect(buffer.text).toBe("crow sails");
    });

    test("@core pagehide sends new text once and does not drain pending replies", async () => {
        const clock = new Clock();
        const buffer = new Buffer("crow");
        const ordinary: Array<(result: SaveNoteResult) => void> = [];
        const leaving: Array<{ change: unknown; inFlight: unknown; resolve: (result: SaveNoteResult) => void }> = [];
        const loop = new SaveLoop({
            rev: 1, text: buffer.text, buffer, setTimer: clock.set, clearTimer: clock.clear,
            save: () => new Promise(resolve => ordinary.push(resolve)),
            saveLeaving: (_rev, request) => new Promise(resolve => leaving.push({ change: request.change, inFlight: request.inFlight, resolve })),
            onStatus: () => {}, onConflicts: () => {},
        });
        buffer.text = "crow sails";
        void loop.saveNow();
        buffer.text = "crow sails north";
        loop.changed();
        loop.leave();
        loop.leave();
        expect(leaving).toHaveLength(1);
        expect(leaving[0]!.change).toEqual({ from: 4, to: 4, insert: " sails north" });
        expect(leaving[0]!.inFlight).toBeDefined();
        ordinary[0]!(success(2));
        await settle();
        leaving[0]!.resolve(success(3));
        await settle();
        clock.tick(10000);
        expect(ordinary).toHaveLength(1);
        expect(loop.snapshot()).toEqual({ rev: 3, text: "crow sails north" });
    });

    test("@core pagehide sends changed conflict updates and defers metadata reads", async () => {
        const clock = new Clock();
        const buffer = new Buffer("crow");
        const updates: NoteConflictUpdate[] = [{ id: 1, mine: "first" }];
        const ordinary: Array<(result: SaveNoteResult) => void> = [];
        const leaving: Array<{ updates: readonly NoteConflictUpdate[]; resolve: (result: SaveNoteResult) => void }> = [];
        const acknowledged: Array<readonly NoteConflictUpdate[]> = [];
        let metadataReads = 0;
        const loop = new SaveLoop({
            rev: 1, text: buffer.text, buffer, setTimer: clock.set, clearTimer: clock.clear,
            prepareUpdates: () => updates,
            onUpdatesSaved: saved => { acknowledged.push(saved); updates.length = 0; },
            onUpdatesSettled: () => { metadataReads++; },
            save: () => new Promise(resolve => ordinary.push(resolve)),
            saveLeaving: (_rev, _request, sent) => new Promise(resolve => leaving.push({ updates: sent, resolve })),
            onStatus: () => {}, onConflicts: () => {},
        });
        void loop.saveNow();
        updates[0] = { id: 1, mine: "second" };
        loop.leave();
        expect(leaving[0]!.updates).toEqual([{ id: 1, mine: "second" }]);
        leaving[0]!.resolve(success(2));
        await settle();
        ordinary[0]!(success(3));
        await settle();
        clock.tick(10000);
        expect(acknowledged).toEqual([[{ id: 1, mine: "second" }]]);
        expect(ordinary).toHaveLength(1);
        expect(metadataReads).toBe(0);
        loop.resume();
        await settle();
        expect(metadataReads).toBe(1);
    });

    test("a rejected conflict update retries from the same base while leaving", async () => {
        const buffer = new Buffer("crow");
        const calls: Array<{ rev: number; text: string; updates: readonly NoteConflictUpdate[]; seq: number; inFlight: number | undefined }> = [];
        const updates: NoteConflictUpdate[] = [{ id: 7, mine: "pirate" }];
        let acknowledgements = 0;
        const loop = new SaveLoop({
            rev: 1, text: "crow", buffer,
            prepareUpdates: () => updates,
            onUpdatesSaved: () => {
                acknowledgements++;
                updates.length = 0;
                return acknowledgements === 1;
            },
            save: async () => { throw new Error("Unexpected ordinary save"); },
            saveLeaving: async (rev, request, sent, editor) => {
                const change = request.change;
                const text = "crow".slice(0, change.from) + change.insert + "crow".slice(change.to);
                calls.push({ rev, text, updates: sent.map(({ id, mine }) => ({ id, mine })), seq: editor.seq, inFlight: request.inFlight?.seq });
                return success(calls.length + 1);
            },
            onStatus: () => {}, onConflicts: () => {},
        });
        buffer.text = "pirate aboard";
        loop.changed();
        loop.leave();
        await settle();
        await settle();
        expect(calls).toEqual([
            { rev: 1, text: "pirate aboard", updates: [{ id: 7, mine: "pirate" }], seq: 1, inFlight: undefined },
            { rev: 1, text: "pirate aboard", updates: [], seq: 2, inFlight: 1 },
        ]);
        expect(loop.snapshot()).toEqual({ rev: 3, text: "pirate aboard" });
        loop.stop();
    });

    test("@core resume preserves unsaved text and permits later typing to save", async () => {
        const buffer = new Buffer("crow");
        const { clock, calls, loop } = setup(buffer);
        buffer.text = "crow sails";
        loop.changed();
        loop.leave();
        clock.tick(10000);
        expect(calls).toHaveLength(0);
        expect(buffer.text).toBe("crow sails");
        loop.resume();
        buffer.text += " north";
        loop.changed();
        clock.tick(800);
        expect(calls[0]!.text).toBe("crow sails north");
        calls[0]!.resolve(success(2));
        await settle();
    });

    test("reports saved for a projected head without re-preparing updates for status", async () => {
        const buffer = new Buffer("visible draft");
        const statuses: SaveStatus[] = [];
        let preparations = 0;
        const loop = new SaveLoop({
            rev: 1, text: "head", buffer,
            prepareText: () => "head",
            prepareUpdates: () => { preparations++; return []; },
            save: async () => { throw new Error("unexpected save"); },
            onStatus: status => statuses.push(status), onConflicts: () => {},
        });
        expect(await loop.saveNow()).toBe(true);
        expect(statuses.at(-1)).toBe("saved");
        expect(preparations).toBe(1);
    });

    test("saves update-only changes with snapshots and drains in-flight updates", async () => {
        const buffer = new Buffer("crow");
        const pending: NoteConflictUpdate[] = [{ id: 1, mine: "first", foldIds: [2] }];
        const calls: Array<{ rev: number; updates: readonly NoteConflictUpdate[]; resolve: (result: SaveNoteResult) => void }> = [];
        const saved: Array<readonly NoteConflictUpdate[]> = [];
        const loop = new SaveLoop({
            rev: 1, text: buffer.text, buffer,
            prepareUpdates: () => pending,
            onUpdatesSaved: updates => {
                saved.push(updates);
                for (const update of updates) {
                    const index = pending.findIndex(item => item.id === update.id && item.mine === update.mine);
                    if (index !== -1) pending.splice(index, 1);
                }
            },
            save: (rev, _text, updates) => new Promise(resolve => calls.push({ rev, updates, resolve })),
            onStatus: () => {}, onConflicts: () => {},
        });
        const saving = loop.saveNow();
        (pending[0]!.foldIds as number[]).push(3);
        pending[0] = { id: 1, mine: "second" };
        loop.changed();
        expect(calls[0]!.updates).toEqual([{ id: 1, mine: "first", foldIds: [2] }]);
        calls[0]!.resolve(success(2));
        await settle();
        expect(calls[1]!.rev).toBe(2);
        expect(calls[1]!.updates).toEqual([{ id: 1, mine: "second" }]);
        calls[1]!.resolve(success(3));
        expect(await saving).toBe(true);
        expect(saved).toHaveLength(2);
        expect(pending).toEqual([]);
        loop.stop();
    });

    test("retains failed updates and applies conflicts before notifying", async () => {
        const buffer = new Buffer("crow");
        const updates: NoteConflictUpdate[] = [{ id: 1, mine: "mine" }];
        const events: string[] = [];
        const conflict: NoteConflict = { id: 2, doc: "note", rev: 2, kept: "head", base: "base", mine: "mine", suggested: null, author: "user", state: "open", createdAt: 1 };
        let fail = true;
        const loop = new SaveLoop({
            rev: 1, text: buffer.text, buffer,
            prepareUpdates: () => updates,
            onUpdatesSaved: () => { events.push("updates"); updates.length = 0; },
            save: async () => { if (fail) throw new Error("failed"); return success(2, null, [conflict]); },
            applySaveResult: (_sent, _saved, _patch, conflicts) => { expect(conflicts).toEqual([conflict]); events.push("apply"); },
            onStatus: () => {}, onConflicts: () => { events.push("conflicts"); },
        });
        expect(await loop.saveNow()).toBe(false);
        expect(updates).toHaveLength(1);
        expect(events).toEqual([]);
        await settle();
        fail = false;
        expect(await loop.saveNow()).toBe(true);
        expect(events).toEqual(["updates", "apply", "conflicts"]);
    });
    test("@core calls the default timers with the global receiver", async () => {
        const clock = new Clock();
        const originalSetTimeout = globalThis.setTimeout;
        const originalClearTimeout = globalThis.clearTimeout;
        let clears = 0;
        globalThis.setTimeout = function (this: unknown, callback: () => void, delay: number) {
            if (this !== globalThis) throw new TypeError("Illegal invocation");
            return clock.set(callback, delay);
        } as typeof globalThis.setTimeout;
        globalThis.clearTimeout = function (this: unknown, timer: ReturnType<typeof setTimeout>) {
            if (this !== globalThis) throw new TypeError("Illegal invocation");
            clears++;
            clock.clear(timer);
        } as typeof globalThis.clearTimeout;
        try {
            const buffer = new Buffer("crow");
            const calls: Array<{ rev: number; text: string }> = [];
            const loop = new SaveLoop({
                rev: 1,
                text: buffer.text,
                buffer,
                save: async (rev, text) => {
                    calls.push({ rev, text });
                    return success(2);
                },
                onStatus: () => {},
                onConflicts: () => {},
            });
            buffer.text = "crow sails";
            loop.changed();
            loop.changed();
            expect(clears).toBe(1);
            clock.tick(800);
            await settle();
            expect(calls).toEqual([{ rev: 1, text: "crow sails" }]);
        } finally {
            globalThis.setTimeout = originalSetTimeout;
            globalThis.clearTimeout = originalClearTimeout;
        }
    });

    test("@core waits 800 ms after the last edit and saves against the held revision", async () => {
        const buffer = new Buffer("crow");
        const { clock, calls, loop, statuses } = setup(buffer);
        buffer.text = "crow sails";
        loop.changed();
        clock.tick(799);
        expect(calls).toHaveLength(0);
        buffer.text = "crow sails north";
        loop.changed();
        clock.tick(799);
        expect(calls).toHaveLength(0);
        clock.tick(1);
        expect(calls.map(({ rev, text }) => ({ rev, text }))).toEqual([{ rev: 1, text: "crow sails north" }]);
        calls[0]!.resolve(success(2));
        await settle();
        expect(statuses.at(-1)?.status).toBe("saved");
    });

    for (const latency of [5, 400]) {
        test(`continuous typing bounds background saves with ${latency} ms replies`, async () => {
            const clock = new Clock();
            const buffer = new Buffer("crow");
            const statuses: SaveStatus[] = [];
            const texts: string[] = [];
            const loop = new SaveLoop({
                rev: 1, text: buffer.text, buffer, setTimer: clock.set, clearTimer: clock.clear,
                save: async (_rev, text) => new Promise(resolve => {
                    texts.push(text);
                    clock.set(() => resolve(success(texts.length + 1)), latency);
                }),
                onStatus: status => { statuses.push(status); }, onConflicts: () => {},
            });
            for (let index = 0; index < 3000; index++) {
                buffer.text += "x";
                loop.changed();
                for (let step = 0; step < 4; step++) { clock.tick(5); await settle(); }
            }
            for (let step = 0; step < 300; step++) { clock.tick(5); await settle(); }
            expect(texts.length).toBeGreaterThanOrEqual(12);
            expect(texts.length).toBeLessThanOrEqual(13);
            expect(texts.at(-1)).toBe(buffer.text);
            expect(statuses.filter(status => status === "saved").length).toBeLessThanOrEqual(13);
            expect(statuses.at(-1)).toBe("saved");
            loop.stop();
        });
    }

    test("a rejected background save defers its retry and keeps its predecessor", async () => {
        const clock = new Clock();
        const buffer = new Buffer("crow");
        const updates: NoteConflictUpdate[] = [{ id: 7, mine: "pirate" }];
        const calls: Array<{ seq: number; inFlight?: number }> = [];
        const merges: Array<{ base?: string; head?: string }> = [];
        let first = true;
        const loop = new SaveLoop({
            rev: 1, text: buffer.text, buffer, setTimer: clock.set, clearTimer: clock.clear,
            prepareUpdates: () => updates,
            onUpdatesSaved: () => { updates.length = 0; if (first) { first = false; return true; } },
            save: async (_rev, _text, _updates, editor) => { calls.push({ seq: editor.seq }); return success(2); },
            saveLeaving: async (_rev, leaving, _updates, editor) => { calls.push({ seq: editor.seq, inFlight: leaving.inFlight?.seq }); return success(3); },
            applySaveResult: (_sent, _saved, _patch, _conflicts, _rejected, base, head) => { merges.push({ base, head }); },
            onStatus: () => {}, onConflicts: () => {},
        });
        buffer.text = "crow sails";
        loop.changed();
        clock.tick(800);
        await settle();
        expect(calls).toEqual([{ seq: 1 }]);
        buffer.text += " north";
        loop.changed();
        clock.tick(800);
        await settle();
        expect(calls).toEqual([{ seq: 1 }, { seq: 2, inFlight: 1 }]);
        expect(merges).toEqual([{ base: "crow sails", head: "crow sails" }]);
        expect(loop.snapshot().text).toBe("crow sails north");
        loop.stop();
    });

    for (const action of ["flush", "leave"] as const) {
        test(`${action} preserves a rejected background save as predecessor`, async () => {
            const clock = new Clock();
            const buffer = new Buffer("crow");
            const updates: NoteConflictUpdate[] = [{ id: 7, mine: "pirate" }];
            const calls: Array<{ seq: number; inFlight?: number }> = [];
            const merges: Array<{ base?: string; head?: string }> = [];
            let first = true;
            const loop = new SaveLoop({
                rev: 1, text: buffer.text, buffer, setTimer: clock.set, clearTimer: clock.clear,
                prepareUpdates: () => updates,
                onUpdatesSaved: () => { updates.length = 0; if (first) { first = false; return true; } },
                save: async (_rev, _text, _updates, editor) => { calls.push({ seq: editor.seq }); return success(2); },
                saveLeaving: async (_rev, leaving, _updates, editor) => { calls.push({ seq: editor.seq, inFlight: leaving.inFlight?.seq }); return success(3); },
                applySaveResult: (_sent, _saved, _patch, _conflicts, _rejected, base, head) => { merges.push({ base, head }); },
                onStatus: () => {}, onConflicts: () => {},
            });
            buffer.text = "crow sails";
            loop.changed();
            clock.tick(800);
            await settle();
            buffer.text += " north";
            loop.changed();
            if (action === "flush") expect(await loop.saveNow()).toBe(true);
            else { loop.leave(); await loop.waitForPending(); }
            expect(calls).toEqual([{ seq: 1 }, { seq: 2, inFlight: 1 }]);
            expect(merges).toEqual([{ base: "crow sails", head: "crow sails" }]);
            expect(loop.snapshot().text).toBe("crow sails north");
            loop.stop();
        });
    }

    test("@core continuous typing starts a save at least every five seconds", async () => {
        const buffer = new Buffer("crow");
        const { clock, calls, loop } = setup(buffer);
        for (let index = 0; index < 12; index++) {
            buffer.text += "x";
            loop.changed();
            clock.tick(400);
        }
        expect(calls).toHaveLength(0);
        clock.tick(200);
        expect(calls).toHaveLength(1);
        expect(calls[0]!.text).toBe(`crow${"x".repeat(12)}`);
        calls[0]!.resolve(success(2));
        await settle();
        for (let index = 0; index < 12; index++) {
            buffer.text += "y";
            loop.changed();
            clock.tick(400);
        }
        expect(calls).toHaveLength(1);
        clock.tick(200);
        expect(calls).toHaveLength(2);
        expect(calls[1]!.text).toBe(`crow${"x".repeat(12)}${"y".repeat(12)}`);
        calls[1]!.resolve(success(3));
        await settle();
        loop.stop();
    });

    test("@core an unanswered save is aborted after ten seconds and retried with its predecessor", async () => {
        const clock = new Clock();
        const buffer = new Buffer("crow");
        const ordinary: Array<{ seq: number; signal: AbortSignal }> = [];
        const retries: Array<{ request: import("../../../extensions/notes/browser/api.ts").LeavingSave; seq: number; resolve: (result: SaveNoteResult) => void }> = [];
        let active = 0;
        let maximumActive = 0;
        const statuses: Array<{ status: SaveStatus; message?: string }> = [];
        const loop = new SaveLoop({
            rev: 1, text: buffer.text, buffer, setTimer: clock.set, clearTimer: clock.clear,
            save: (_rev, _text, _updates, editor, signal) => {
                if (ordinary.length > 0) return Promise.resolve(success(3));
                return new Promise((_resolve, reject) => {
                    active++;
                    maximumActive = Math.max(maximumActive, active);
                    ordinary.push({ seq: editor.seq, signal });
                    signal.addEventListener("abort", () => { active--; reject(new DOMException("Aborted", "AbortError")); }, { once: true });
                });
            },
            saveLeaving: (_rev, request, _updates, editor) => new Promise(resolve => {
                active++;
                maximumActive = Math.max(maximumActive, active);
                retries.push({ request, seq: editor.seq, resolve: result => { active--; resolve(result); } });
            }),
            onStatus: (status, message) => statuses.push({ status, message }), onConflicts: () => {},
        });
        buffer.text = "crow sails";
        loop.changed();
        clock.tick(800);
        buffer.text = "crow sails north";
        loop.changed();
        clock.tick(9_999);
        await settle();
        expect(ordinary[0]!.signal.aborted).toBe(false);
        expect(retries).toHaveLength(0);
        clock.tick(1);
        await settle();
        expect(ordinary[0]!.signal.aborted).toBe(true);
        expect(statuses.at(-1)).toEqual({ status: "error", message: OFFLINE_MESSAGE });
        expect(retries).toHaveLength(0);
        clock.tick(1_000);
        await settle();
        expect(retries).toHaveLength(1);
        expect(retries[0]!.seq).toBeGreaterThan(ordinary[0]!.seq);
        expect(retries[0]!.request.inFlight).toEqual({ seq: ordinary[0]!.seq, change: { from: 4, to: 4, insert: " sails" } });
        expect(retries[0]!.request.change).toEqual({ from: 4, to: 4, insert: " sails" });
        expect(maximumActive).toBe(1);
        retries[0]!.resolve(success(2));
        await settle();
        expect(loop.snapshot()).toEqual({ rev: 2, text: "crow sails" });
        clock.tick(800);
        await settle();
        expect(loop.snapshot()).toEqual({ rev: 3, text: "crow sails north" });
        expect(buffer.text).toBe("crow sails north");
        loop.stop();
    });

    test("@core a timed-out save retains text in a file-backed store whether it landed or not", async () => {
        const root = mkdtempSync(join(tmpdir(), "notes-timeout-"));
        const store = NotesStore.open(join(root, "notes.db"));
        try {
            for (const landed of [false, true]) {
                const note = store.create({ title: "Note", text: "crow", author: "person" });
                const clock = new Clock();
                const buffer = new Buffer(note.text);
                const statuses: Array<{ status: SaveStatus; message?: string }> = [];
                let first = true;
                const loop = new SaveLoop({
                    rev: note.headRev, text: note.text, buffer, setTimer: clock.set, clearTimer: clock.clear,
                    save: (baseRev, text, _updates, editor, signal) => {
                        if (!first) return Promise.resolve(store.save({ id: note.id, baseRev, text, editor, author: "person" }));
                        first = false;
                        return new Promise((_resolve, reject) => {
                            if (landed) store.save({ id: note.id, baseRev, text, editor, author: "person" });
                            signal.addEventListener("abort", () => reject(new DOMException("Aborted", "AbortError")), { once: true });
                        });
                    },
                    saveLeaving: async (baseRev, leaving, _updates, editor) => store.save({
                        id: note.id, baseRev, base: leaving.base, change: leaving.change,
                        inFlight: leaving.inFlight, editor, author: "person",
                    }),
                    onStatus: (status, message) => { statuses.push({ status, message }); }, onConflicts: () => {},
                });
                buffer.text = "crow sails";
                loop.changed();
                clock.tick(800);
                buffer.text += " north";
                loop.changed();
                clock.tick(10_000);
                await settle();
                expect(statuses.at(-1)).toEqual({ status: "error", message: OFFLINE_MESSAGE });
                clock.tick(1_000);
                await settle();
                await settle();
                expect(store.read(note.id)!.text).toBe("crow sails");
                clock.tick(800);
                await settle();
                expect({ text: store.read(note.id)!.text, status: statuses.at(-1) }).toEqual({ text: "crow sails north", status: { status: "saved", message: undefined } });
                expect(store.conflicts(note.id, { state: "open" }).conflicts).toHaveLength(0);
                loop.stop();
            }
        } finally {
            store.close();
            rmSync(root, { recursive: true, force: true });
        }
    });

    test("@core resuming with an unanswered save preserves a reverted draft", async () => {
        const clock = new Clock();
        const buffer = new Buffer("crow");
        const retries: import("../../../extensions/notes/browser/api.ts").LeavingSave[] = [];
        let first = true;
        const loop = new SaveLoop({
            rev: 1, text: buffer.text, buffer, setTimer: clock.set, clearTimer: clock.clear,
            save: (_rev, _text, _updates, _editor, signal) => {
                if (!first) return Promise.resolve(success(4));
                first = false;
                return new Promise((_resolve, reject) => {
                    signal.addEventListener("abort", () => reject(new DOMException("Aborted", "AbortError")), { once: true });
                });
            },
            saveLeaving: async (_rev, request) => { retries.push(request); return success(3); },
            onStatus: () => {}, onConflicts: () => {},
        });
        buffer.text = "crow sails";
        loop.changed();
        clock.tick(800);
        loop.leave();
        clock.tick(10_000);
        await settle();
        buffer.text = "crow";
        loop.resume();
        expect(loop.receive(1, 2, "crow sails", () => { buffer.text = "crow sails"; })).toBe(false);
        clock.tick(1_000);
        await settle();
        await settle();
        expect(retries).toHaveLength(1);
        expect(retries[0]!.change).toEqual({ from: 4, to: 4, insert: " sails" });
        expect(retries[0]!.inFlight?.change).toEqual({ from: 4, to: 4, insert: " sails" });
        expect(loop.snapshot().text).toBe("crow sails");
        clock.tick(800);
        await settle();
        expect(loop.snapshot().text).toBe("crow");
        expect(buffer.text).toBe("crow");
        loop.stop();
    });

    test("@core a timeout retries even if the editor returned to the previous text", async () => {
        const clock = new Clock();
        const buffer = new Buffer("crow");
        const retries: import("../../../extensions/notes/browser/api.ts").LeavingSave[] = [];
        let first = true;
        const loop = new SaveLoop({
            rev: 1, text: buffer.text, buffer, setTimer: clock.set, clearTimer: clock.clear,
            save: (_rev, _text, _updates, _editor, signal) => {
                if (!first) return Promise.resolve(success(4));
                first = false;
                return new Promise((_resolve, reject) => {
                    signal.addEventListener("abort", () => reject(new DOMException("Aborted", "AbortError")), { once: true });
                });
            },
            saveLeaving: async (_rev, request) => { retries.push(request); return success(3); },
            onStatus: () => {}, onConflicts: () => {},
        });
        buffer.text = "crow sails";
        loop.changed();
        clock.tick(800);
        buffer.text = "crow";
        loop.changed();
        clock.tick(10_000);
        await settle();
        clock.tick(1_000);
        await settle();
        await settle();
        expect(retries).toHaveLength(1);
        expect(retries[0]!.change).toEqual({ from: 4, to: 4, insert: " sails" });
        expect(retries[0]!.inFlight?.change).toEqual({ from: 4, to: 4, insert: " sails" });
        expect(loop.snapshot().text).toBe("crow sails");
        clock.tick(800);
        await settle();
        expect(loop.snapshot().text).toBe("crow");
        expect(buffer.text).toBe("crow");
        loop.stop();
    });

    test("@core the five-second deadline restarts after an in-flight save", async () => {
        const buffer = new Buffer("crow");
        const { clock, calls, loop } = setup(buffer);
        buffer.text += " sails";
        loop.changed();
        clock.tick(800);
        expect(calls).toHaveLength(1);
        for (let index = 0; index < 13; index++) {
            buffer.text += "x";
            loop.changed();
            clock.tick(400);
        }
        expect(calls).toHaveLength(1);
        calls[0]!.resolve(success(2));
        await settle();
        expect(calls).toHaveLength(1);
        clock.tick(800);
        expect(calls).toHaveLength(2);
        expect(calls[1]!.text).toBe(`crow sails${"x".repeat(13)}`);
        calls[1]!.resolve(success(3));
        await settle();
        loop.stop();
    });

    test("@core saveNow flushes immediately and serializes changes made in flight", async () => {
        const buffer = new Buffer("crow");
        const { clock, calls, loop } = setup(buffer);
        buffer.text = "crow sails";
        loop.changed();
        const first = loop.saveNow();
        expect(calls).toHaveLength(1);
        buffer.text = "crow sails north";
        loop.changed();
        clock.tick(800);
        expect(calls).toHaveLength(1);
        calls[0]!.resolve(success(2));
        await settle();
        expect(calls.map(({ rev, text }) => ({ rev, text }))).toEqual([
            { rev: 1, text: "crow sails" },
            { rev: 2, text: "crow sails north" },
        ]);
        calls[1]!.resolve(success(3));
        expect(await first).toBe(true);
    });

    test("@core a poll save starts the debounce after an in-flight edit settles", async () => {
        const buffer = new Buffer("crow");
        const { clock, calls, statuses, loop } = setup(buffer);
        buffer.text = "crow sails";
        loop.changed();
        const saving = loop.saveForPoll();
        expect(calls).toHaveLength(1);
        buffer.text = "crow sails north";
        loop.changed();
        clock.tick(800);
        expect(calls).toHaveLength(1);
        calls[0]!.resolve(success(2));
        expect(await saving).toBe(true);
        expect(calls).toHaveLength(1);
        expect(statuses.at(-1)?.status).toBe("waiting");
        clock.tick(799);
        expect(calls).toHaveLength(1);
        clock.tick(1);
        expect(calls.map(({ rev, text }) => ({ rev, text }))).toEqual([
            { rev: 1, text: "crow sails" },
            { rev: 2, text: "crow sails north" },
        ]);
        calls[1]!.resolve(success(3));
        await settle();
        expect(statuses.at(-1)?.status).toBe("saved");
    });

    test("@core an explicit flush promotes an in-flight poll save to a drain", async () => {
        const buffer = new Buffer("crow");
        const { calls, loop } = setup(buffer);
        buffer.text = "crow sails";
        const poll = loop.saveForPoll();
        buffer.text = "crow sails north";
        loop.changed();
        const flush = loop.saveNow();
        buffer.text = "crow sails north aboard";
        loop.changed();
        calls[0]!.resolve(success(2));
        await settle();
        expect(calls.map(({ rev, text }) => ({ rev, text }))).toEqual([
            { rev: 1, text: "crow sails" },
            { rev: 2, text: "crow sails north aboard" },
        ]);
        buffer.text = "crow sails north aboard again";
        loop.changed();
        calls[1]!.resolve(success(3));
        await settle();
        expect(calls.map(({ rev, text }) => ({ rev, text }))).toEqual([
            { rev: 1, text: "crow sails" },
            { rev: 2, text: "crow sails north aboard" },
            { rev: 3, text: "crow sails north aboard again" },
        ]);
        calls[2]!.resolve(success(4));
        expect(await poll).toBe(true);
        expect(await flush).toBe(true);
    });

    test("@core applies a returned patch and reports conflicts with kept text", async () => {
        const buffer = new Buffer("crow");
        const { calls, notices, loop } = setup(buffer);
        buffer.text = "crow sails";
        const saving = loop.saveNow();
        const conflict: NoteConflict = {
            id: 1, doc: "note_1", rev: 2, at: 1, blockId: "paragraph", kept: "head text", base: "base", mine: "mine",
            suggested: null, author: "user", state: "open", createdAt: 1,
        };
        calls[0]!.resolve({
            ...success(2, [{ from: 0, to: 4, insert: "raven" }], [conflict]),
            ids: {
                aliases: [{ id: "old", target: "new" }],
                deletedIds: ["deleted"],
                strippedIds: ["copied"],
                duplicates: ["duplicate"],
            },
        });
        expect(await saving).toBe(true);
        expect(buffer.text).toBe("raven sails");
        expect(notices).toEqual([[conflict]]);
        expect(calls).toHaveLength(1);
    });

    test("@core reports a failed save, keeps the text and permits retry", async () => {
        const buffer = new Buffer("crow");
        const { calls, statuses, loop } = setup(buffer);
        buffer.text = "crow sails";
        const first = loop.saveNow();
        calls[0]!.reject(new Error("disk is full"));
        expect(await first).toBe(false);
        expect(buffer.text).toBe("crow sails");
        expect(statuses.at(-1)).toEqual({ status: "error", message: "disk is full" });
        await settle();
        const retry = loop.saveNow();
        expect(calls[1]!.rev).toBe(1);
        expect(calls[1]!.text).toBe("crow sails");
        calls[1]!.resolve(success(2));
        expect(await retry).toBe(true);
        expect(statuses.at(-1)?.status).toBe("saved");
    });

    test("@core pausing during a save preserves the draft and stops later saves", async () => {
        const buffer = new Buffer("crow");
        let blocked = false;
        const { clock, calls, statuses, loop } = setup(buffer, buffer.text, () => blocked ? "Copy your draft." : undefined);
        buffer.text = "crow sails";
        const saving = loop.saveNow();
        buffer.text = "crow sails north";
        blocked = true;
        loop.changed();
        calls[0]!.resolve(success(2, [{ from: 0, to: 4, insert: "raven" }]));
        expect(await saving).toBe(false);
        expect(buffer.text).toBe("crow sails north");
        expect(loop.snapshot()).toEqual({ rev: 2, text: "raven sails" });
        expect(statuses.at(-1)).toEqual({ status: "error", message: "Copy your draft." });
        clock.tick(1000);
        expect(calls).toHaveLength(1);
        expect(await loop.saveNow()).toBe(false);
        expect(calls).toHaveLength(1);
    });

    test("@core stopping during conflict metadata loading does not update the closed editor", async () => {
        const buffer = new Buffer("crow sails");
        let release: (() => void) | undefined;
        const gate = new Promise<void>(resolve => { release = resolve; });
        const loop = new SaveLoop({
            rev: 1, text: "crow", buffer,
            save: async () => success(2, [{ from: 0, to: 4, insert: "raven" }]),
            onUpdatesSaved: async () => { await gate; },
            onStatus: () => {}, onConflicts: () => {},
        });
        const saving = loop.saveNow();
        await settle();
        loop.stop();
        release!();
        expect(await saving).toBe(false);
        expect(buffer.text).toBe("crow sails");
    });

    test("@core stopping during a save does not update the closed editor", async () => {
        const buffer = new Buffer("crow");
        const { calls, statuses, loop } = setup(buffer);
        buffer.text = "crow sails";
        const saving = loop.saveNow();
        loop.stop();
        calls[0]!.resolve(success(2, [{ from: 0, to: 4, insert: "raven" }]));
        expect(await saving).toBe(false);
        expect(buffer.text).toBe("crow sails");
        expect(statuses.at(-1)?.status).toBe("saving");
    });
});
