import { expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { NotesStore, ParagraphChangedError } from "../../../extensions/notes/store.ts";

test("block ID requests reuse a racing ID and preserve the caller author", () => {
    const dir = mkdtempSync(join(tmpdir(), "notes-block-request-"));
    const first = NotesStore.open(join(dir, "notes.db"));
    const second = NotesStore.open(join(dir, "notes.db"));
    try {
        const note = first.create({ title: "Crow", text: "one\ntwo\n", author: "person" });
        const a = first.blockId({ id: note.id, baseRev: 1, paragraph: 1, author: "editor:crow" });
        const b = second.blockId({ id: note.id, baseRev: 1, paragraph: 1, author: "person" });
        expect(a.blockId).toMatch(/^[a-z0-9]{6}$/);
        expect(b.blockId).toBe(a.blockId);
        expect(b.rev).toBe(a.rev);
        expect(first.history(note.id).revisions[0]?.author).toBe("editor:crow");
        first.save({ id: note.id, baseRev: a.rev, text: `one\nchanged ^${a.blockId}\n`, author: "person" });
        expect(() => second.blockId({ id: note.id, baseRev: 1, paragraph: 1, author: "person" })).toThrow(ParagraphChangedError);
    } finally {
        first.close();
        second.close();
        rmSync(dir, { recursive: true, force: true });
    }
});

test("simultaneous block ID requests write one revision", async () => {
    const dir = mkdtempSync(join(tmpdir(), "notes-block-race-"));
    const path = join(dir, "notes.db");
    const store = NotesStore.open(path);
    try {
        const note = store.create({ title: "Crow", text: "treasure", author: "person" });
        const barrier = new SharedArrayBuffer(8);
        const state = new Int32Array(barrier);
        const launch = () => new Promise<{ result?: { blockId: string; rev: number }; error?: string }>((resolve, reject) => {
            const worker = new Worker(new URL("./fixtures/block-id-worker.ts", import.meta.url).href);
            worker.onmessage = (event) => resolve(event.data);
            worker.onerror = reject;
            worker.postMessage({ path, id: note.id, barrier });
        });
        const results = [launch(), launch()];
        const deadline = Date.now() + 3000;
        while (Atomics.load(state, 0) < 2 && Date.now() < deadline) await Bun.sleep(1);
        Atomics.store(state, 1, 1);
        Atomics.notify(state, 1, 2);
        const [first, second] = await Promise.all(results);
        expect(first?.error).toBeUndefined();
        expect(second?.error).toBeUndefined();
        expect(first?.result?.blockId).toBe(second?.result?.blockId);
        expect(first?.result?.rev).toBe(2);
        expect(second?.result?.rev).toBe(2);
        expect(store.history(note.id).revisions).toHaveLength(2);
    } finally {
        store.close();
        rmSync(dir, { recursive: true, force: true });
    }
});
