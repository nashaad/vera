import { expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { NotesOfflineError } from "../../../extensions/notes/browser/api.ts";
import { EditorBuffer } from "../../../extensions/notes/browser/editor-buffer.ts";
import { SaveLoop } from "../../../extensions/notes/browser/save-loop.ts";
import { NotesStore } from "../../../extensions/notes/store.ts";
import type { SaveNoteResult } from "../../../extensions/notes/types.ts";
import { installDOM } from "../../../packages/notes/test/dom.ts";

class Clock {
    private now = 0;
    private next = 0;
    private tasks = new Map<number, { at: number; run: () => void }>();
    set = (run: () => void, delay: number): ReturnType<typeof setTimeout> => {
        const id = ++this.next;
        this.tasks.set(id, { at: this.now + delay, run });
        return id as unknown as ReturnType<typeof setTimeout>;
    };
    clear = (id: ReturnType<typeof setTimeout>): void => { this.tasks.delete(id as unknown as number); };
    async tick(ms: number): Promise<void> {
        const end = this.now + ms;
        while (true) {
            const task = [...this.tasks.entries()].sort((a, b) => a[1].at - b[1].at || a[0] - b[0])[0];
            if (!task || task[1].at > end) break;
            this.now = task[1].at;
            this.tasks.delete(task[0]);
            task[1].run();
            await settle();
        }
        this.now = end;
        await settle();
    }
    get size(): number { return this.tasks.size; }
}

async function settle(): Promise<void> {
    for (let i = 0; i < 40; i++) await Promise.resolve();
}

function random(seed: number): () => number {
    let state = seed;
    return () => {
        state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
        return state;
    };
}

for (const firstSeed of [1, 101, 201]) test(`@core seeded offline retries preserve independently raced paragraphs ${firstSeed} to ${firstSeed + 99}`, async () => {
    const restoreDOM = installDOM();
    const root = mkdtempSync(join(tmpdir(), "notes-random-retry-"));
    try {
        for (let seed = firstSeed; seed < firstSeed + 100; seed++) {
            const next = random(seed);
            const store = NotesStore.open(join(root, `${seed}.db`));
            const base = Array.from({ length: 6 }, (_, i) => `static paragraph ${i}`).join("\n\n");
            const note = store.create({ title: "Note", text: base, author: "person" });
            const clock = new Clock();
            let a!: SaveLoop;
            let b!: SaveLoop;
            const aElement = document.createElement("div");
            const bElement = document.createElement("div");
            document.body.append(aElement, bElement);
            const aBuffer = new EditorBuffer(aElement, base, () => a.changed(), undefined, [], { source: true });
            const bBuffer = new EditorBuffer(bElement, base, () => b.changed(), undefined, [], { source: true });
            const token = (label: string) => `marker${seed}${label}end`;
            const ledger = new Map<string, Set<string>>();
            const replace = (buffer: EditorBuffer, paragraph: number, label: string) => {
                const original = `static paragraph ${paragraph}`;
                const text = buffer.getText();
                const from = text.indexOf(original);
                if (from < 0 || text.indexOf(original, from + 1) !== -1) throw new Error(`seed ${seed}: paragraph ${paragraph} not uniquely static: ${text}`);
                const shared = seed % 7 === 0 && (label === "A0" || label === "B0") ? ` ${token("shared")}` : "";
                const insert = token(label) + shared;
                buffer.view.dispatch({ changes: { from, to: from + original.length, insert } });
                for (const word of insert.match(/\w+/g) ?? []) {
                    const authors = ledger.get(word) ?? new Set<string>();
                    authors.add(label[0]!);
                    ledger.set(word, authors);
                }
            };
            let release!: (result: SaveNoteResult) => void;
            let releaseLeave!: (result: SaveNoteResult) => void;
            let held!: SaveNoteResult;
            let heldLeave!: SaveNoteResult;
            let replayFirst!: () => SaveNoteResult;
            let replayLeave!: () => SaveNoteResult;
            let first = true;
            let firstLeave = true;
            let losses = 0;
            let offlinePhase = false;
            let predecessors = 0;
            try {
                a = new SaveLoop({
                    rev: note.headRev, text: base, buffer: aBuffer, setTimer: clock.set, clearTimer: clock.clear,
                    save: async (baseRev, text, updates, editor) => {
                        const request = { id: note.id, baseRev, text, conflictUpdates: updates, editor, author: "A" };
                        const result = store.save(request);
                        if (first) {
                            first = false;
                            replayFirst = () => store.save(request);
                            held = result;
                            return await new Promise<SaveNoteResult>(resolve => { release = resolve; });
                        }
                        if (offlinePhase && losses > 0) { losses--; throw new NotesOfflineError(); }
                        return result;
                    },
                    saveLeaving: async (baseRev, leaving, updates, editor) => {
                        if (leaving.inFlight) predecessors++;
                        const request = { id: note.id, baseRev, ...leaving, conflictUpdates: updates, editor, author: "A" };
                        const result = store.save(request);
                        if (firstLeave) {
                            firstLeave = false;
                            replayLeave = () => store.save(request);
                            heldLeave = result;
                            return await new Promise<SaveNoteResult>(resolve => { releaseLeave = resolve; });
                        }
                        if (offlinePhase && losses > 0) { losses--; throw new NotesOfflineError(); }
                        return result;
                    },
                    onStatus: () => {}, onConflicts: () => {},
                });
                b = new SaveLoop({
                    rev: note.headRev, text: base, buffer: bBuffer, setTimer: clock.set, clearTimer: clock.clear,
                    save: async (baseRev, text, updates, editor) => store.save({ id: note.id, baseRev, text, conflictUpdates: updates, editor, author: "B" }),
                    saveLeaving: async (baseRev, leaving, updates, editor) => store.save({ id: note.id, baseRev, ...leaving, conflictUpdates: updates, editor, author: "B" }),
                    onStatus: () => {}, onConflicts: () => {},
                });
                replace(aBuffer, 0, "A0");
                const old = a.saveForPoll();
                await settle();
                replace(bBuffer, 0, "B0");
                await clock.tick(next() % 100);
                expect(await b.saveNow()).toBe(true);
                expect(store.conflicts(note.id, { state: "open" }).conflicts.length).toBeGreaterThan(0);
                if (next() % 2 === 0) await clock.tick(next() % 200);
                replace(aBuffer, 1, "A1");
                a.leave();
                await settle();
                a.resume();
                replace(aBuffer, 4, "A4");
                a.leave();
                await a.waitForPending();
                expect(predecessors).toBeGreaterThan(1);
                const newer = a.snapshot();
                if (next() % 2 === 0) {
                    release(held);
                    await settle();
                    releaseLeave(heldLeave);
                } else {
                    releaseLeave(heldLeave);
                    await settle();
                    release(held);
                }
                await old;
                await settle();
                expect(a.snapshot()).toEqual(newer);
                release(structuredClone(held));
                releaseLeave(structuredClone(heldLeave));
                await settle();
                expect(a.snapshot()).toEqual(newer);
                const beforeReplay = store.read(note.id);
                const conflictsBeforeReplay = store.conflicts(note.id, { state: "open" }).conflicts;
                const replays = next() % 2 === 0 ? [replayFirst, replayLeave] : [replayLeave, replayFirst];
                for (const replay of replays) {
                    expect(replay).toThrow(expect.objectContaining({ code: "superseded" }));
                }
                expect(store.read(note.id)).toEqual(beforeReplay);
                expect(store.conflicts(note.id, { state: "open" }).conflicts).toEqual(conflictsBeforeReplay);
                expect(a.snapshot()).toEqual(newer);
                a.resume();
                replace(aBuffer, 2, "A2");
                offlinePhase = true;
                losses = 1 + next() % 3;
                expect(await a.saveForPoll()).toBe(false);
                if (next() % 2 === 0) {
                    replace(aBuffer, 3, "A3");
                    replace(bBuffer, 3, "B3");
                } else {
                    replace(bBuffer, 3, "B3");
                    replace(aBuffer, 3, "A3");
                }
                await clock.tick(next() % 100);
                expect(await b.saveNow()).toBe(true);
                while (losses > 0) expect(await a.saveNow()).toBe(false);
                expect(await a.saveNow()).toBe(true);
                await clock.tick(1000 + next() % 100);
                expect(await a.saveNow()).toBe(true);
                await a.waitForPending();
                await b.waitForPending();
                expect(a.isSaving()).toBe(false);
                expect(b.isSaving()).toBe(false);
                const open = store.conflicts(note.id, { state: "open" }).conflicts;
                expect(open.length).toBeGreaterThan(0);
                store.resolve({ conflict: open[next() % open.length]!.id, choice: "theirs", author: "person" });
                const texts = [store.read(note.id)!.text];
                for (const state of ["open", "resolved"] as const) {
                    let before: number | undefined;
                    do {
                        const page = store.conflicts(note.id, { state, before, limit: 1 });
                        texts.push(...page.conflicts.map(row => row.mine));
                        before = page.nextBefore ?? undefined;
                    } while (before !== undefined);
                }
                const counts = new Map<string, number>();
                for (const text of texts) for (const word of text.match(/\w+/g) ?? []) counts.set(word, (counts.get(word) ?? 0) + 1);
                for (const [word, authors] of ledger) {
                    const total = counts.get(word) ?? 0;
                    expect({ seed, word, present: total >= 1, withinLimit: total <= authors.size }).toEqual({ seed, word, present: true, withinLimit: true });
                }
            } finally {
                a?.stop();
                b?.stop();
                aBuffer.destroy();
                bBuffer.destroy();
                aElement.remove();
                bElement.remove();
                store.close();
                expect(clock.size).toBe(0);
            }
        }
    } finally {
        rmSync(root, { recursive: true, force: true });
        restoreDOM();
    }
}, 120000);
