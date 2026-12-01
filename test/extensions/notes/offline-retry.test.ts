import { expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { NotesOfflineError, OFFLINE_MESSAGE } from "../../../extensions/notes/browser/api.ts";
import { PollLoop } from "../../../extensions/notes/browser/poll-loop.ts";
import { SaveLoop, type SaveBuffer } from "../../../extensions/notes/browser/save-loop.ts";
import { NotesStore } from "../../../extensions/notes/store.ts";
import type { NoteTextChange } from "../../../extensions/notes/types.ts";

class Clock {
    now = 0;
    next = 0;
    tasks = new Map<number, { at: number; run: () => void }>();
    set = (run: () => void, delay: number): ReturnType<typeof setTimeout> => {
        const id = ++this.next;
        this.tasks.set(id, { at: this.now + delay, run });
        return id as unknown as ReturnType<typeof setTimeout>;
    };
    clear = (id: ReturnType<typeof setTimeout>) => { this.tasks.delete(id as unknown as number); };
    async tick(ms: number): Promise<void> {
        const end = this.now + ms;
        while (true) {
            const next = [...this.tasks.entries()].sort((a, b) => a[1].at - b[1].at)[0];
            if (!next || next[1].at > end) break;
            this.now = next[1].at;
            this.tasks.delete(next[0]);
            next[1].run();
            for (let i = 0; i < 30; i++) await Promise.resolve();
        }
        this.now = end;
        for (let i = 0; i < 30; i++) await Promise.resolve();
    }
}

class Buffer implements SaveBuffer {
    constructor(public text: string) {}
    getText(): string { return this.text; }
    beginSave(): void {}
    endSave(): void {}
    applyPatch(patch: readonly NoteTextChange[]): void {
        for (const change of [...patch].reverse()) this.text = this.text.slice(0, change.from) + change.insert + this.text.slice(change.to);
    }
}

test("@core offline polls back off to a cap and reset on success", async () => {
    const clock = new Clock();
    const calls: number[] = [];
    let offline = true;
    const poll = new PollLoop({
        poll: request => request(async () => { calls.push(clock.now); if (offline) throw new NotesOfflineError(); }),
        isSaving: () => false, isVisible: () => true, subscribeVisibility: () => () => {},
        now: () => clock.now, setTimer: clock.set, clearTimer: clock.clear,
    });
    poll.start();
    await clock.tick(23_000);
    expect(calls).toEqual([1000, 2000, 4000, 8000, 13000, 18000, 23000]);
    offline = false;
    await clock.tick(5_000);
    await clock.tick(1_000);
    expect(calls.slice(-2)).toEqual([28000, 29000]);
    poll.stop();
    expect(clock.tasks.size).toBe(0);
});

test("@core offline saves retry with a five second cap", async () => {
    const clock = new Clock();
    const buffer = new Buffer("crow");
    const calls: number[] = [];
    const fail = async () => { calls.push(clock.now); throw new NotesOfflineError(); };
    const loop = new SaveLoop({
        rev: 1, text: "crow", buffer, setTimer: clock.set, clearTimer: clock.clear,
        save: fail, saveLeaving: fail, onStatus: () => {}, onConflicts: () => {},
    });
    buffer.text = "crow sails";
    loop.changed();
    await clock.tick(22_800);
    expect(calls).toEqual([800, 1800, 3800, 7800, 12800, 17800, 22800]);
    loop.stop();
});

test("hidden save retries retain the original backoff", async () => {
    const oldDocument = Object.getOwnPropertyDescriptor(globalThis, "document");
    const doc = Object.assign(new EventTarget(), { visibilityState: "hidden" });
    Object.defineProperty(globalThis, "document", { configurable: true, value: doc });
    const clock = new Clock();
    const buffer = new Buffer("crow");
    const calls: number[] = [];
    const fail = async () => { calls.push(clock.now); throw new NotesOfflineError(); };
    const loop = new SaveLoop({
        rev: 1, text: "crow", buffer, setTimer: clock.set, clearTimer: clock.clear,
        save: fail, saveLeaving: fail, onStatus: () => {}, onConflicts: () => {},
    });
    try {
        buffer.text = "crow sails";
        loop.changed();
        await clock.tick(31_800);
        expect(calls).toEqual([800, 1800, 3800, 7800, 15800, 31800]);
    } finally {
        loop.stop();
        if (oldDocument) Object.defineProperty(globalThis, "document", oldDocument); else Reflect.deleteProperty(globalThis, "document");
    }
});

test("@core reconnect events retry offline saves only while visible and never overlap", async () => {
    const oldWindow = Object.getOwnPropertyDescriptor(globalThis, "window");
    const oldDocument = Object.getOwnPropertyDescriptor(globalThis, "document");
    const win = new EventTarget();
    const doc = Object.assign(new EventTarget(), { visibilityState: "visible" });
    Object.defineProperty(globalThis, "window", { configurable: true, value: win });
    Object.defineProperty(globalThis, "document", { configurable: true, value: doc });
    const clock = new Clock();
    const buffer = new Buffer("crow");
    let calls = 0;
    let finish: (() => void) | undefined;
    const loop = new SaveLoop({
        rev: 1, text: "crow", buffer, setTimer: clock.set, clearTimer: clock.clear,
        save: async () => { calls++; throw new NotesOfflineError(); },
        saveLeaving: async () => {
            calls++;
            await new Promise<void>(resolve => { finish = resolve; });
            throw new NotesOfflineError();
        },
        onStatus: () => {}, onConflicts: () => {},
    });
    try {
        buffer.text = "crow sails";
        loop.changed();
        await clock.tick(800);
        expect(calls).toBe(1);
        doc.visibilityState = "hidden";
        win.dispatchEvent(new Event("online"));
        win.dispatchEvent(new Event("focus"));
        doc.dispatchEvent(new Event("visibilitychange"));
        expect(calls).toBe(1);
        doc.visibilityState = "visible";
        doc.dispatchEvent(new Event("visibilitychange"));
        expect(calls).toBe(2);
        win.dispatchEvent(new Event("online"));
        win.dispatchEvent(new Event("focus"));
        expect(calls).toBe(2);
        finish?.();
        await clock.tick(0);
        expect(calls).toBe(3);
        finish?.();
        await clock.tick(0);
        expect(calls).toBe(3);
        loop.stop();
        win.dispatchEvent(new Event("online"));
        expect(calls).toBe(3);
    } finally {
        loop.stop();
        if (oldWindow) Object.defineProperty(globalThis, "window", oldWindow); else Reflect.deleteProperty(globalThis, "window");
        if (oldDocument) Object.defineProperty(globalThis, "document", oldDocument); else Reflect.deleteProperty(globalThis, "document");
    }
});

test("a reconnect during the first pending save retries after failure without overlap", async () => {
    const oldWindow = Object.getOwnPropertyDescriptor(globalThis, "window");
    const win = new EventTarget();
    Object.defineProperty(globalThis, "window", { configurable: true, value: win });
    const clock = new Clock();
    const buffer = new Buffer("crow");
    let failFirst!: () => void;
    let calls = 0;
    const loop = new SaveLoop({
        rev: 1, text: "crow", buffer, setTimer: clock.set, clearTimer: clock.clear,
        save: async () => {
            calls++;
            await new Promise<void>(resolve => { failFirst = resolve; });
            throw new NotesOfflineError();
        },
        saveLeaving: async () => { calls++; throw new NotesOfflineError(); },
        onStatus: () => {}, onConflicts: () => {},
    });
    try {
        buffer.text = "crow sails";
        loop.changed();
        await clock.tick(800);
        win.dispatchEvent(new Event("online"));
        win.dispatchEvent(new Event("focus"));
        expect(calls).toBe(1);
        failFirst();
        await clock.tick(0);
        expect(calls).toBe(2);
        await clock.tick(999);
        expect(calls).toBe(2);
    } finally {
        loop.stop();
        if (oldWindow) Object.defineProperty(globalThis, "window", oldWindow); else Reflect.deleteProperty(globalThis, "window");
    }
});

test("a hidden page keeps the original save retry deadline across events", async () => {
    const oldWindow = Object.getOwnPropertyDescriptor(globalThis, "window");
    const oldDocument = Object.getOwnPropertyDescriptor(globalThis, "document");
    const win = new EventTarget();
    const doc = Object.assign(new EventTarget(), { visibilityState: "visible" });
    Object.defineProperty(globalThis, "window", { configurable: true, value: win });
    Object.defineProperty(globalThis, "document", { configurable: true, value: doc });
    const clock = new Clock();
    const buffer = new Buffer("crow");
    const calls: number[] = [];
    const fail = async () => { calls.push(clock.now); throw new NotesOfflineError(); };
    const loop = new SaveLoop({
        rev: 1, text: "crow", buffer, setTimer: clock.set, clearTimer: clock.clear,
        save: fail, saveLeaving: fail, onStatus: () => {}, onConflicts: () => {},
    });
    try {
        buffer.text = "crow sails";
        loop.changed();
        await clock.tick(7800);
        expect(calls).toEqual([800, 1800, 3800, 7800]);
        doc.visibilityState = "hidden";
        doc.dispatchEvent(new Event("visibilitychange"));
        await clock.tick(2000);
        win.dispatchEvent(new Event("online"));
        win.dispatchEvent(new Event("focus"));
        await clock.tick(5999);
        expect(calls).toEqual([800, 1800, 3800, 7800]);
        await clock.tick(1);
        expect(calls).toEqual([800, 1800, 3800, 7800, 15800]);
    } finally {
        loop.stop();
        if (oldWindow) Object.defineProperty(globalThis, "window", oldWindow); else Reflect.deleteProperty(globalThis, "window");
        if (oldDocument) Object.defineProperty(globalThis, "document", oldDocument); else Reflect.deleteProperty(globalThis, "document");
    }
});

for (const landed of [false, true]) for (const reverted of [false, true]) {
    test(`@core offline retry retains ${reverted ? "reverted" : "new"} text when predecessor ${landed ? "landed" : "did not land"}`, async () => {
        const root = mkdtempSync(join(tmpdir(), "notes-offline-"));
        const store = NotesStore.open(join(root, "notes.db"));
        try {
            const note = store.create({ title: "Note", text: "crow", author: "person" });
            const clock = new Clock();
            const buffer = new Buffer(note.text);
            const statuses: string[] = [];
            let offline = true;
            let first = true;
            let calls = 0;
            const loop = new SaveLoop({
                rev: note.headRev, text: note.text, buffer, setTimer: clock.set, clearTimer: clock.clear,
                save: async (baseRev, text, _updates, editor) => {
                    calls++;
                    if (first) {
                        first = false;
                        if (landed) store.save({ id: note.id, baseRev, text, editor, author: "person" });
                        throw new NotesOfflineError();
                    }
                    if (offline) throw new NotesOfflineError();
                    return store.save({ id: note.id, baseRev, text, editor, author: "person" });
                },
                saveLeaving: async (baseRev, request, _updates, editor) => {
                    calls++;
                    if (offline) throw new NotesOfflineError();
                    return store.save({ id: note.id, baseRev, base: request.base, change: request.change, inFlight: request.inFlight, editor, author: "person" });
                },
                onStatus: (status, message) => statuses.push(message ?? status), onConflicts: () => {},
            });
            buffer.text = "crow sails";
            loop.changed();
            await clock.tick(800);
            expect(statuses.at(-1)).toBe(OFFLINE_MESSAGE);
            buffer.text = reverted ? "crow" : "crow sails north";
            loop.changed();
            await clock.tick(3_000);
            expect(calls).toBe(3);
            const beforeRetryStatus = statuses.length;
            offline = false;
            await clock.tick(4_000);
            expect(calls).toBe(4);
            expect(store.read(note.id)!.text).toBe("crow sails");
            expect(buffer.text).toBe(reverted ? "crow" : "crow sails north");
            expect(statuses.at(-1)).toBe("waiting");
            await clock.tick(799);
            expect(calls).toBe(4);
            expect(statuses.slice(beforeRetryStatus)).not.toContain("saved");
            expect(statuses.at(-1)).not.toBe("saved");
            await clock.tick(201);
            expect(calls).toBe(5);
            expect(store.read(note.id)!.text).toBe(buffer.text);
            expect(buffer.text).toBe(reverted ? "crow" : "crow sails north");
            expect(store.conflicts(note.id, { state: "open" }).conflicts).toHaveLength(0);
            expect(statuses.at(-1)).toBe("saved");
            loop.stop();
            expect(clock.tasks.size).toBe(0);
        } finally {
            store.close();
            rmSync(root, { recursive: true, force: true });
        }
    });
}

test("@core an HTTP error after offline recovery permits a later edit to save", async () => {
    const clock = new Clock();
    const buffer = new Buffer("crow");
    const statuses: string[] = [];
    let calls = 0;
    const loop = new SaveLoop({
        rev: 1, text: "crow", buffer, setTimer: clock.set, clearTimer: clock.clear,
        save: async () => { calls++; throw new NotesOfflineError(); },
        saveLeaving: async () => { calls++; throw new Error("disk is full"); },
        onStatus: (status, message) => statuses.push(message ?? status), onConflicts: () => {},
    });
    buffer.text = "crow sails";
    loop.changed();
    await clock.tick(800);
    expect(statuses.at(-1)).toBe(OFFLINE_MESSAGE);
    await clock.tick(1_000);
    expect(statuses.at(-1)).toBe("disk is full");
    expect(loop.isOffline()).toBe(false);
    buffer.text += " north";
    loop.changed();
    await clock.tick(800);
    expect(calls).toBe(3);
    loop.stop();
    expect(clock.tasks.size).toBe(0);
});
