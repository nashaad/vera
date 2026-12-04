import { expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { NotesStore } from "../../../extensions/notes/store.ts";
import { NOTES_SCHEMA_VERSION } from "../../../extensions/notes/schema.ts";
import type { SaveNoteInput, SaveNoteResult } from "../../../extensions/notes/types.ts";

interface WorkerReady {
    readonly type: "ready";
}

interface WorkerSaved {
    readonly type: "saved";
    readonly result: SaveNoteResult;
}

interface WorkerError {
    readonly type: "error";
    readonly message: string;
}

type WorkerMessage = WorkerReady | WorkerSaved | WorkerError;
type WorkerOutcome = WorkerSaved | WorkerError;

interface SaveWorker {
    readonly ready: Promise<void>;
    readonly outcome: Promise<WorkerOutcome>;
}

function startSaveWorker(path: string, input: SaveNoteInput, gate: SharedArrayBuffer): SaveWorker {
    const worker = new Worker(new URL("./fixtures/save-worker.ts", import.meta.url), { type: "module" });
    let markReady!: () => void;
    let finish!: (outcome: WorkerOutcome) => void;
    const ready = new Promise<void>((resolve) => { markReady = resolve; });
    const outcome = new Promise<WorkerOutcome>((resolve) => { finish = resolve; });
    worker.onmessage = (event: MessageEvent<WorkerMessage>) => {
        if (event.data.type === "ready") {
            markReady();
        } else {
            markReady();
            finish(event.data);
        }
    };
    worker.onerror = (event) => {
        markReady();
        finish({ type: "error", message: event.message });
    };
    worker.postMessage({ path, input, gate });
    return { ready, outcome };
}

test("@core concurrent file saves merge and every revision rebuilds after reopening", async () => {
    const root = mkdtempSync(join(tmpdir(), "vera-notes-race-"));
    const path = join(root, "notes.db");
    const store = NotesStore.open(path);
    try {
        const base = "one\ntwo\nthree\nfour\n";
        const note = store.create({ title: "Chart", text: base, author: "person", now: 1 });
        const gateBuffer = new SharedArrayBuffer(Int32Array.BYTES_PER_ELEMENT);
        const gate = new Int32Array(gateBuffer);
        const workers = [
            startSaveWorker(path, { id: note.id, baseRev: 1, text: "one\nTWO\nthree\nfour\n", author: "editor:a", now: 2 }, gateBuffer),
            startSaveWorker(path, { id: note.id, baseRev: 1, text: "one\ntwo\nTHREE\nfour\n", author: "editor:b", now: 3 }, gateBuffer),
        ];
        await Promise.all(workers.map((worker) => worker.ready));
        Atomics.store(gate, 0, 1);
        Atomics.notify(gate, 0);
        const outcomes = await Promise.all(workers.map((worker) => worker.outcome));
        for (const outcome of outcomes) {
            if (outcome.type === "error") throw new Error(outcome.message);
        }
        const results = outcomes.map((outcome) => (outcome as WorkerSaved).result).sort((a, b) => a.rev - b.rev);
        expect(results.map((result) => [result.rev, result.merged, result.conflicts.length]))
            .toEqual([[2, false, 0], [3, true, 0]]);
        const merged = "one\nTWO\nTHREE\nfour\n";
        expect(store.read(note.id)).toMatchObject({ headRev: 3, text: merged });
        const texts = [base, store.revision(note.id, 2), merged];
        for (let rev = 4; rev <= 105; rev += 1) {
            const lastWord = rev === 105 ? "lastharbor" : "seafaring";
            const text = `one\nTWO\nTHREE\nvoyage ${rev} ${lastWord}\n`;
            expect(store.save({ id: note.id, baseRev: rev - 1, text, author: "person", now: rev }).rev).toBe(rev);
            texts.push(text);
        }
        const raw = new Database(path);
        try {
            expect(raw.query<{ rev: number }, [string]>(
                "SELECT rev FROM revisions WHERE doc = ? AND snapshot IS NOT NULL ORDER BY rev",
            ).all(note.id).map((row) => row.rev)).toEqual([1, 50, 100]);
            expect(raw.query<{ count: number }, [string]>(
                "SELECT COUNT(*) AS count FROM revisions WHERE doc = ? AND rev > 1 AND reverse_patch IS NULL",
            ).get(note.id)?.count).toBe(0);
        } finally {
            raw.close();
        }
        store.close();
        const reopened = NotesStore.open(path);
        try {
            expect(reopened.search("lastharbor").notes.map((entry) => entry.id)).toEqual([note.id]);
            const corrupt = new Database(path);
            try {
                const patch = corrupt.query<{ reverse_patch: string }, [string]>(
                    "SELECT reverse_patch FROM revisions WHERE doc = ? AND rev = 104",
                ).get(note.id)!.reverse_patch;
                corrupt.query<null, [string, string]>(
                    "UPDATE revisions SET reverse_patch = ? WHERE doc = ? AND rev = 104",
                ).run("invalid patch", note.id);
                expect(reopened.revision(note.id, 49)).toBe(texts[48]!);
                expect(() => reopened.revision(note.id, 103)).toThrow("Invalid reverse patch at revision 104");
                corrupt.query<null, [string, string]>(
                    "UPDATE revisions SET reverse_patch = ? WHERE doc = ? AND rev = 104",
                ).run(patch, note.id);
            } finally {
                corrupt.close();
            }
            for (let rev = 1; rev <= texts.length; rev += 1) {
                expect(reopened.revision(note.id, rev)).toBe(texts[rev - 1]!);
            }
            expect(reopened.restore({ id: note.id, rev: 42, author: "person", now: 106 })).toEqual({ rev: 106 });
            expect(reopened.revision(note.id, 105)).toBe(texts[104]!);
            expect(reopened.revision(note.id, 106)).toBe(texts[41]!);
        } finally {
            reopened.close();
        }
        const newer = new Database(path);
        try {
            newer.exec("PRAGMA user_version = 99");
            expect(() => NotesStore.open(path)).toThrow(`schema 99 is newer than supported schema ${NOTES_SCHEMA_VERSION}`);
            expect(newer.query<{ user_version: number }, []>("PRAGMA user_version").get()?.user_version).toBe(99);
        } finally {
            newer.close();
        }
    } finally {
        try { store.close(); } catch {}
        rmSync(root, { recursive: true, force: true });
    }
}, 15_000);

test("failed conflict writes roll back the text, revision and FTS together", () => {
    const root = mkdtempSync(join(tmpdir(), "vera-notes-rollback-"));
    const path = join(root, "notes.db");
    const store = NotesStore.open(path);
    const raw = new Database(path);
    try {
        const base = "Launch on Friday\nCargo waiting\n";
        const note = store.create({ title: "Launch", text: base, author: "person", now: 1 });
        const head = "Launch on Monday\nCargo waiting\n";
        const mine = "Launch on Friday with toast\nCargo ready\n";
        store.save({ id: note.id, baseRev: 1, text: head, author: "editor:a", now: 2 });
        raw.exec("CREATE TRIGGER reject_conflict BEFORE INSERT ON conflicts BEGIN SELECT RAISE(ABORT, 'no conflict'); END");
        expect(() => store.save({ id: note.id, baseRev: 1, text: mine, author: "editor:b", now: 3 })).toThrow("no conflict");
        expect(store.read(note.id)).toMatchObject({ headRev: 2, text: head, updatedAt: 2 });
        expect(store.history(note.id).revisions.map((entry) => entry.rev)).toEqual([2, 1]);
        expect(store.search("ready").notes).toEqual([]);
        expect(raw.query<{ count: number }, []>("SELECT COUNT(*) AS count FROM conflicts").get()?.count).toBe(0);
        raw.exec("DROP TRIGGER reject_conflict");
        const result = store.save({ id: note.id, baseRev: 1, text: mine, author: "editor:b", now: 3 });
        expect(result).toMatchObject({ rev: 3, merged: true, conflicts: [{ kept: "Launch on Monday", state: "open" }] });
        expect(store.read(note.id)?.text).toBe("Launch on Monday\nCargo ready\n");
        expect(store.search("ready").notes[0]?.id).toBe(note.id);
        store.close();
        const reopened = NotesStore.open(path);
        try {
            expect(reopened.revision(note.id, 1)).toBe(base);
            expect(reopened.revision(note.id, 2)).toBe(head);
            expect(reopened.revision(note.id, 3)).toBe("Launch on Monday\nCargo ready\n");
            expect(raw.query<{ kept: string; mine: string; state: string }, []>(
                "SELECT kept, mine, state FROM conflicts",
            ).get()).toEqual({ kept: "Launch on Monday", mine: "Launch on Friday with toast", state: "open" });
        } finally {
            reopened.close();
        }
    } finally {
        raw.close();
        try { store.close(); } catch {}
        rmSync(root, { recursive: true, force: true });
    }
});
