import { expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { NotesStore } from "../../../extensions/notes/store.ts";
import type { ConflictChoice } from "../../../extensions/notes/types.ts";

interface ResolutionCase {
    readonly choice: ConflictChoice;
    readonly paragraph: string;
}

const resolutionCases: readonly ResolutionCase[] = [
    { choice: "theirs", paragraph: "Launch on Monday ^launch" },
    { choice: "mine", paragraph: "Launch on Friday with toast ^launch" },
    { choice: "suggested", paragraph: "Launch on Monday with toast ^launch" },
    { choice: "edited", paragraph: "Launch at dawn ^launch" },
];

for (const example of resolutionCases) {
    test(`@core late save persists its anchor and resolves ${example.choice} after an insertion`, () => {
        const root = mkdtempSync(join(tmpdir(), "notes-resolve-"));
        const path = join(root, "notes.db");
        let store = NotesStore.open(path);
        try {
            const base = "Start\nLaunch on Friday ^launch\nCargo waiting\nEnd\n";
            const head = "Start\nLaunch on Monday ^launch\nCargo waiting\nEnd\n";
            const mine = "Start\nLaunch on Friday with toast ^launch\nCargo ready\nEnd\n";
            const merged = "Start\nLaunch on Monday ^launch\nCargo ready\nEnd\n";
            const moved = "Start\nA new map\nLaunch on Monday ^launch\nCargo ready\nEnd\n";
            const note = store.create({ title: "Crow", text: base, author: "person", now: 1 });
            expect(store.save({ id: note.id, baseRev: 1, text: head, author: "head", now: 2 }).rev).toBe(2);
            const late = store.save({ id: note.id, baseRev: 1, text: mine, author: "late", now: 3 });
            expect(late).toMatchObject({ rev: 3, merged: true });
            expect(late.conflicts).toHaveLength(1);
            const conflict = late.conflicts[0]!;
            expect(conflict).toMatchObject({
                rev: 3, at: 1, blockId: "launch", kept: "Launch on Monday ^launch",
                base: "Launch on Friday ^launch", mine: "Launch on Friday with toast ^launch",
                suggested: "Launch on Monday with toast ^launch", state: "open",
            });
            expect(store.read(note.id)?.text).toBe(merged);
            store.close();
            store = NotesStore.open(path);
            expect(store.conflicts(note.id, { state: "open" }).conflicts).toMatchObject([
                { id: conflict.id, rev: 3, at: 1, blockId: "launch", state: "open" },
            ]);
            expect(store.save({ id: note.id, baseRev: 3, text: moved, author: "head", now: 4 }).rev).toBe(4);
            const result = store.resolve({
                conflict: conflict.id, choice: example.choice, text: "Launch at dawn ^launch", author: "resolver", now: 5,
            });
            const expectedRev = example.choice === "theirs" ? 4 : 5;
            expect(result).toEqual(example.choice === "theirs" ? {} : { rev: 5 });
            const expectedText = moved.replace("Launch on Monday ^launch", example.paragraph);
            expect(store.read(note.id)).toMatchObject({ headRev: expectedRev, text: expectedText });
            expect(store.revision(note.id, 3)).toBe(merged);
            expect(store.revision(note.id, 4)).toBe(moved);
            if (example.choice !== "theirs") {
                expect(store.history(note.id).revisions[0]).toMatchObject({
                    rev: 5, baseRev: 4, author: "resolver", kind: "save",
                });
            }
            store.close();
            store = NotesStore.open(path);
            expect(store.read(note.id)).toMatchObject({ headRev: expectedRev, text: expectedText });
            expect(store.conflicts(note.id, { state: "open" }).conflicts).toEqual([]);
            expect(store.conflicts(note.id, { state: "resolved" }).conflicts).toMatchObject([
                { id: conflict.id, at: 1, blockId: "launch", state: example.choice },
            ]);
        } finally {
            try { store.close(); } catch {}
            rmSync(root, { recursive: true, force: true });
        }
    });
}

interface DeletionCase {
    readonly name: string;
    readonly head: string;
    readonly mine: string;
    readonly kept: string;
    readonly expected: string;
    readonly deleted: boolean;
}

const deletionCases: readonly DeletionCase[] = [
    {
        name: "restores a paragraph deleted by the head",
        head: "Start\nTail\n",
        mine: "Start\nLost edit ^old\nTail\n",
        kept: "",
        expected: "Start\nLost edit ^old\nTail\n",
        deleted: false,
    },
    {
        name: "deletes a paragraph edited by the head",
        head: "Start\nLost head ^old\nTail\n",
        mine: "Start\nTail\n",
        kept: "Lost head ^old",
        expected: "Start\nTail\n",
        deleted: true,
    },
];

for (const example of deletionCases) {
    test(`@core resolving a real deletion conflict ${example.name}`, () => {
        const root = mkdtempSync(join(tmpdir(), "notes-resolve-delete-"));
        const path = join(root, "notes.db");
        const store = NotesStore.open(path);
        try {
            const note = store.create({ title: "Crow", text: "Start\nLost ^old\nTail\n", author: "person", now: 1 });
            store.create({ title: "Log", text: "[[Crow#^old]]", author: "person", now: 2 });
            expect(store.save({ id: note.id, baseRev: 1, text: example.head, author: "head", now: 2 }).rev).toBe(2);
            const late = store.save({ id: note.id, baseRev: 1, text: example.mine, author: "late", now: 3 });
            expect(late).toMatchObject({ rev: 2, merged: true });
            expect(late.conflicts).toHaveLength(1);
            const conflict = late.conflicts[0]!;
            expect(conflict).toMatchObject({ rev: 2, at: 1, blockId: "old", kept: example.kept, state: "open" });
            expect(store.resolve({ conflict: conflict.id, choice: "mine", author: "resolver", now: 4 })).toEqual({ rev: 3 });
            expect(store.read(note.id)).toMatchObject({ headRev: 3, text: example.expected });
            expect(store.conflicts(note.id, { state: "resolved" }).conflicts).toMatchObject([{ id: conflict.id, state: "mine" }]);
            const database = new Database(path, { readonly: true });
            try {
                const record = database.query<{ kind: string; rev: number }, [string]>(
                    "SELECT kind, rev FROM block_ids WHERE doc = ? AND id = 'old'",
                ).get(note.id);
                expect(record).toEqual(example.deleted ? { kind: "deleted", rev: 3 } : null);
            } finally {
                database.close();
            }
        } finally {
            store.close();
            rmSync(root, { recursive: true, force: true });
        }
    });
}

test("@core a late conflict without a block ID still resolves from its stored line index", () => {
    const root = mkdtempSync(join(tmpdir(), "notes-resolve-no-id-"));
    const store = NotesStore.open(join(root, "notes.db"));
    try {
        const note = store.create({ title: "Crow", text: "Start\nLaunch Friday\nEnd\n", author: "person" });
        store.save({ id: note.id, baseRev: 1, text: "Start\nLaunch Monday\nEnd\n", author: "head" });
        const late = store.save({ id: note.id, baseRev: 1, text: "Start\nLaunch Tuesday\nEnd\n", author: "late" });
        expect(late.conflicts).toHaveLength(1);
        const conflict = late.conflicts[0]!;
        expect(conflict).toMatchObject({ rev: 2, at: 1, blockId: null });
        expect(store.resolve({ conflict: conflict.id, choice: "mine", author: "resolver" })).toEqual({ rev: 3 });
        expect(store.read(note.id)?.text).toBe("Start\nLaunch Tuesday\nEnd\n");
    } finally {
        store.close();
        rmSync(root, { recursive: true, force: true });
    }
});
