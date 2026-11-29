import { expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DELETED_RETENTION_MS, MAX_NOTE_BYTES, NotesStore } from "../../../extensions/notes/store.ts";

function withMemory(run: (store: NotesStore) => void): void {
    const store = NotesStore.open(":memory:");
    try {
        run(store);
    } finally {
        store.close();
    }
}

test("@core notes create a first revision and keep UTF-8 bytes exactly", () => {
    withMemory((store) => {
        const text = "# Crow's chart\r\n\tCafé 🐦\r\n";
        const note = store.create({ title: "Chart", text, author: "person", now: 1234 });
        expect(note).toEqual({
            id: expect.stringMatching(/^note_[0-7][0-9A-HJKMNP-TV-Z]{25}$/),
            title: "Chart",
            kind: "markdown",
            headRev: 1,
            text,
            bytes: Buffer.byteLength(text),
            createdAt: 1234,
            updatedAt: 1234,
            deletedAt: null,
        });
        expect(store.read(note.id)).toEqual(note);
        expect(store.history(note.id)).toEqual({
            revisions: [{ doc: note.id, rev: 1, baseRev: 0, author: "person", kind: "create", createdAt: 1234 }],
            nextBefore: null,
        });
    });
});

test("notes refuse texts larger than 1 MiB in UTF-8 without writing", () => {
    withMemory((store) => {
        const note = store.create({ title: "Full", text: "é".repeat(MAX_NOTE_BYTES / 2), author: "person" });
        expect(note.bytes).toBe(MAX_NOTE_BYTES);
        expect(() => store.create({ title: "Too large", text: `${note.text}x`, author: "person" }))
            .toThrow("note text exceeds the 1 MiB limit");
        expect(store.list().notes.map((entry) => entry.id)).toEqual([note.id]);
    });
});

test("list and search page by updated time and id, without loading note bodies", () => {
    withMemory((store) => {
        for (let index = 0; index < 130; index += 1) {
            store.create({ title: `Chart ${index}`, text: "buried treasure", author: "person", now: 2000 });
        }
        const collect = (search: boolean): string[] => {
            const ids: string[] = [];
            let cursor: { updatedAt: number; id: string } | undefined;
            do {
                const page = search ? store.search("treasure", { cursor }) : store.list({ cursor });
                expect(page.notes.length).toBeLessThanOrEqual(50);
                for (const note of page.notes) {
                    expect("text" in note).toBe(false);
                    ids.push(note.id);
                }
                cursor = page.nextCursor ?? undefined;
            } while (cursor !== undefined);
            return ids;
        };
        const ids = collect(false);
        expect(ids).toHaveLength(130);
        expect(ids).toEqual([...ids].sort().reverse());
        expect(new Set(ids).size).toBe(130);
        expect(collect(true)).toEqual(ids);
        expect(store.list({ limit: 1000 }).notes).toHaveLength(50);
        expect(store.search("treasure", { limit: 1000 }).notes).toHaveLength(50);
        expect(store.find("treasure").notes).toHaveLength(20);
        expect(store.find("treasure", { limit: 1000 }).notes).toHaveLength(100);
        expect(() => store.list({ limit: 0 })).toThrow("positive integer");
        expect(() => store.history(ids[0]!, { before: 0 })).toThrow("positive revision");
    });
});

test("FTS treats punctuation, operators and unmatched quotes as text", () => {
    withMemory((store) => {
        const first = store.create({ title: "Crow", text: `foo-bar and "silver"`, author: "person" });
        store.create({ title: "Squall", text: "foo and bar", author: "person" });
        expect(store.search("foo-bar").notes.map((note) => note.id)).toEqual([first.id]);
        expect(store.search('"silver').notes.map((note) => note.id)).toEqual([first.id]);
        expect(store.search("foo OR bar").notes).toEqual([]);
        expect(store.search('"').notes).toEqual([]);
        expect(store.search("\0").notes).toEqual([]);
        expect(store.search("foo\0bar").notes.map((note) => note.id)).toEqual([first.id]);
        expect(store.search("   ").notes).toEqual([]);
        expect(store.search("silver").notes[0]!.snippet.length).toBeLessThanOrEqual(200);
    });
});

test("rename updates search and soft delete hides a note until purge", () => {
    withMemory((store) => {
        const note = store.create({ title: "Old harbor", text: "buried treasure", author: "person", now: 1 });
        expect(store.rename(note.id, "New harbor", 2)?.updatedAt).toBe(2);
        expect(store.search("Old").notes).toEqual([]);
        expect(store.search("New").notes[0]?.id).toBe(note.id);
        expect(store.delete(note.id, 3)).toBe(true);
        expect(store.delete(note.id, 4)).toBe(false);
        expect(store.read(note.id)).toBeUndefined();
        expect(store.read(note.id, { includeDeleted: true })?.deletedAt).toBe(3);
        expect(store.rename(note.id, "No", 5)).toBeUndefined();
        expect(store.list().notes).toEqual([]);
        expect(store.search("treasure").notes).toEqual([]);
        expect(store.purgeDeleted(DELETED_RETENTION_MS + 2)).toBe(0);
        expect(store.purgeDeleted(DELETED_RETENTION_MS + 3)).toBe(1);
        expect(store.read(note.id, { includeDeleted: true })).toBeUndefined();
        expect(store.history(note.id).revisions).toEqual([]);
    });
});

test("@core file store persists changes, triggers and history across two connections and reopen", () => {
    const root = mkdtempSync(join(tmpdir(), "vera-notes-store-"));
    const path = join(root, "data", "notes.db");
    const first = NotesStore.open(path);
    const second = NotesStore.open(path);
    try {
        const note = first.create({ title: "Old chart", text: "first tide", author: "person", now: 100 });
        expect(second.read(note.id)?.text).toBe("first tide");
        expect(second.rename(note.id, "New chart", 101)?.title).toBe("New chart");
        expect(first.search("New").notes.map((entry) => entry.id)).toEqual([note.id]);
        const raw = new Database(path);
        try {
            expect(raw.query<{ journal_mode: string }, []>("PRAGMA journal_mode").get()?.journal_mode).toBe("wal");
            raw.query("UPDATE documents SET text = ?, bytes = ? WHERE id = ?").run("last voyage", 11, note.id);
            for (let rev = 2; rev <= 105; rev += 1) {
                raw.query("INSERT INTO revisions (doc, rev, base_rev, author, kind, created_at) VALUES (?, ?, ?, 'person', 'save', ?)")
                    .run(note.id, rev, rev - 1, 100 + rev);
            }
        } finally {
            raw.close();
        }
        expect(second.search("tide").notes).toEqual([]);
        expect(second.search("voyage").notes.map((entry) => entry.id)).toEqual([note.id]);
        const p1 = first.history(note.id, { limit: 500 });
        const p2 = first.history(note.id, { before: p1.nextBefore! });
        const p3 = first.history(note.id, { before: p2.nextBefore! });
        expect([p1.revisions.length, p2.revisions.length, p3.revisions.length]).toEqual([50, 50, 5]);
        expect([...p1.revisions, ...p2.revisions, ...p3.revisions].map((rev) => rev.rev))
            .toEqual(Array.from({ length: 105 }, (_, index) => 105 - index));
        expect(p3.nextBefore).toBeNull();
        first.close();
        second.close();
        const reopened = NotesStore.open(path);
        try {
            expect(reopened.read(note.id)).toMatchObject({ title: "New chart", text: "last voyage" });
            expect(reopened.search("voyage").notes[0]?.id).toBe(note.id);
        } finally {
            reopened.close();
        }
    } finally {
        try { first.close(); } catch {}
        try { second.close(); } catch {}
        rmSync(root, { recursive: true, force: true });
    }
});
