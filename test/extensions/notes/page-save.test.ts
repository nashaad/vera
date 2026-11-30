import { describe, expect, test } from "bun:test";
import { SaveLoop, type SaveBuffer, type SaveStatus } from "../../../extensions/notes/browser/save-loop.ts";
import type { NoteConflict, NoteTextChange, SaveNoteResult } from "../../../extensions/notes/types.ts";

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
    await Promise.resolve();
    await Promise.resolve();
}

describe("Notes page save loop", () => {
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
