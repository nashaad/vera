import { expect, test } from "bun:test";
import type { Database } from "bun:sqlite";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { NotesStore } from "../../../extensions/notes/store.ts";

test("backlinks page source paragraphs with one text read per source", () => {
    const dir = mkdtempSync(join(tmpdir(), "notes-backlinks-"));
    const store = NotesStore.open(join(dir, "notes.db"));
    try {
        const target = store.create({ title: "Treasure", text: "gold ^gold", author: "person", now: 1 });
        const older = store.create({ title: "Older map", text: "[[Treasure]] ^older", author: "person", now: 10 });
        const long = `[[Treasure]] ${"x".repeat(220)} ^long`;
        const newer = store.create({ title: "Newer map", text: "draft", author: "person", now: 20 });
        store.save({ id: newer.id, baseRev: 1, text: `${long}\n[[Treasure]] ^second\n[[Treasure]] ^third`, author: "person", now: 30 });

        const database = (store as unknown as { database: Database }).database;
        const query = database.query.bind(database);
        let textReads = 0;
        database.query = ((sql: string) => {
            if (/\bd\.text\b/.test(sql) && /FROM documents d/.test(sql)) textReads++;
            return query(sql);
        }) as typeof database.query;

        const first = store.backlinks(target.id, { limit: 2 });
        expect(first.backlinks).toEqual([
            { id: newer.id, title: "Newer map", paragraph: 0, blockId: "long", rev: 2, text: long.slice(0, 200), updatedAt: 30 },
            { id: newer.id, title: "Newer map", paragraph: 1, blockId: "second", rev: 2, text: "[[Treasure]] ^second", updatedAt: 30 },
        ]);
        expect(first.backlinks[0]!.text).toHaveLength(200);
        expect(first.nextCursor).toEqual({ id: newer.id, updatedAt: 30, line: 1 });
        expect(textReads).toBe(2);

        textReads = 0;
        const second = store.backlinks(target.id, { limit: 2, cursor: first.nextCursor! });
        expect(second.backlinks).toEqual([
            { id: newer.id, title: "Newer map", paragraph: 2, blockId: "third", rev: 2, text: "[[Treasure]] ^third", updatedAt: 30 },
            { id: older.id, title: "Older map", paragraph: 0, blockId: "older", rev: 1, text: "[[Treasure]] ^older", updatedAt: 10 },
        ]);
        expect(second.nextCursor).toBeNull();
        expect(textReads).toBe(3);
    } finally {
        store.close();
        rmSync(dir, { recursive: true, force: true });
    }
});
