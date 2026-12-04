import { expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { NotesOfflineError } from "../../../extensions/notes/browser/api.ts";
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
    clear = (id: ReturnType<typeof setTimeout>): void => { this.tasks.delete(id as unknown as number); };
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

test("@core offline retry preserves committed and later words after store restart", async () => {
    const root = mkdtempSync(join(tmpdir(), "notes-restart-"));
    const path = join(root, "notes.db");
    let store = NotesStore.open(path);
    const clock = new Clock();
    let loop: SaveLoop | undefined;
    try {
        const note = store.create({ title: "Crow", text: "crow", author: "person" });
        const buffer = new Buffer(note.text);
        let calls = 0;
        let leavingCalls = 0;
        const statuses: string[] = [];
        loop = new SaveLoop({
            rev: note.headRev, text: note.text, buffer, setTimer: clock.set, clearTimer: clock.clear,
            save: async (baseRev, text, _updates, editor) => {
                calls++;
                const result = store.save({ id: note.id, baseRev, text, editor, author: "person" });
                if (calls === 1) {
                    expect(store.read(note.id)!.text).toBe("crow sails north");
                    store.close();
                    store = NotesStore.open(path);
                    expect(store.read(note.id)!.text).toBe("crow sails north");
                    throw new NotesOfflineError();
                }
                return result;
            },
            saveLeaving: async (baseRev, request, _updates, editor) => {
                leavingCalls++;
                return store.save({ id: note.id, baseRev, base: request.base, change: request.change, inFlight: request.inFlight, editor, author: "person" });
            },
            onStatus: status => statuses.push(status), onConflicts: () => {},
        });
        buffer.text = "crow sails north";
        loop.changed();
        await clock.tick(800);
        expect(loop.isOffline()).toBe(true);
        buffer.text = "crow sails north toward harbor";
        loop.changed();
        await clock.tick(3_000);
        expect(leavingCalls).toBeGreaterThan(0);
        expect(store.read(note.id)!.text).toBe("crow sails north toward harbor");
        expect(buffer.text).toBe("crow sails north toward harbor");
        expect(store.conflicts(note.id, { state: "open" }).conflicts).toHaveLength(0);
        expect(statuses.at(-1)).toBe("saved");
    } finally {
        loop?.stop();
        store.close();
        rmSync(root, { recursive: true, force: true });
    }
});
