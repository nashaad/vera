import { describe, expect, test } from "bun:test";
import type { Database, Statement } from "bun:sqlite";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { NotesStore } from "../../../extensions/notes/store.ts";

describe("note image links", () => {
    test("@core reuses image statements across file-backed note writes", () => {
        const root = mkdtempSync(join(tmpdir(), "notes-image-statements-"));
        const path = join(root, "notes.db");
        const store = NotesStore.open(path);
        const database = (store as unknown as { database: Database }).database;
        const originalQuery = database.query;
        const originalPrepare = database.prepare;
        const seen = new Map<string, Set<Statement>>();
        const prepared: Statement[] = [];
        const track = (sql: string, statement: Statement, explicitlyPrepared: boolean): void => {
            if (!/\blinks\b|\bimage_items\b|source_path|image_version/i.test(sql)) return;
            let statements = seen.get(sql);
            if (statements === undefined) {
                statements = new Set();
                seen.set(sql, statements);
            }
            statements.add(statement);
            if (explicitlyPrepared) prepared.push(statement);
        };
        database.query = ((...args: unknown[]) => {
            const statement = Reflect.apply(originalQuery, database, args) as Statement;
            if (typeof args[0] === "string") track(args[0], statement, false);
            return statement;
        }) as typeof database.query;
        database.prepare = ((...args: unknown[]) => {
            const statement = Reflect.apply(originalPrepare, database, args) as Statement;
            if (typeof args[0] === "string") track(args[0], statement, true);
            return statement;
        }) as typeof database.prepare;
        try {
            const harbor = store.create({ title: "Harbor", text: "Harbor", author: "user" });
            let warmed = new Map<string, number>();
            let lastId = "";
            let lastItem = "";
            for (let i = 0; i < 35; i++) {
                const item = { id: `img_${i}`, hash: i.toString(16).padStart(64, "0"), mime: "image/png", size: 42 };
                const note = store.transaction(() => {
                    const imported = store.prepareBlockImport(undefined, "[[Harbor]] ![Map](map.png)");
                    return store.createWithImages(
                        { title: `Raven ${i}`, text: imported.text, author: "user" },
                        [{ path: "map.png", item: item.id }], `Raven ${i}.md`, [item], imported.metadata,
                    );
                });
                lastId = note.id;
                lastItem = item.id;
                if (i === 3) warmed = new Map([...seen].map(([sql, statements]) => [sql, statements.size]));
            }
            expect(prepared.length).toBeGreaterThanOrEqual(11);
            expect(seen.size).toBe(warmed.size);
            for (const [sql, statements] of seen) expect(statements.size).toBe(warmed.get(sql) ?? 0);
            expect(store.backlinks(harbor.id).backlinks).toHaveLength(35);
            expect(store.imageLinks(lastId)).toEqual([{ path: "map.png", item: lastItem }]);
            const other = NotesStore.open(join(root, "other.db"));
            try {
                const item = { id: "img_other", hash: "f".repeat(64), mime: "image/png", size: 42 };
                const links = [{ path: "map.png", item: item.id }];
                const note = other.createWithImages({ title: "Other", text: "![Map](map.png)", author: "user" }, links, "other.md", [item]);
                store.close();
                for (const statement of prepared) expect(() => statement.get()).toThrow("finalized");
                expect(other.saveWithImages({ id: note.id, baseRev: 1, text: "Changed ![Map](map.png)", author: "user" }, links).rev).toBe(2);
                expect(other.imageLinks(note.id)).toEqual(links);
            } finally {
                other.close();
            }
            const reopened = NotesStore.open(path);
            try {
                expect(reopened.imageLinks(lastId)).toEqual([{ path: "map.png", item: lastItem }]);
                expect(reopened.revision(lastId, 1)).toBe("[[Harbor]] ![Map](map.png)");
            } finally {
                reopened.close();
            }
        } finally {
            store.close();
            rmSync(root, { recursive: true, force: true });
        }
    });

    test("retains item hashes and the imported source path", () => {
        const root = mkdtempSync(join(tmpdir(), "notes-image-items-"));
        const store = NotesStore.open(join(root, "notes.db"));
        try {
            const item = { id: "img_first", hash: "a".repeat(64), mime: "image/png", size: 42 };
            const note = store.createWithImages({ title: "Crow", text: "text", author: "user" }, [{ path: "a.png", item: item.id }], "folder/crow.md", [item]);
            store.rename(note.id, "Renamed");
            expect(store.sourcePath(note.id)).toBe("folder/crow.md");
            store.saveWithImages({ id: note.id, baseRev: 1, text: "text", author: "user" }, [], "other/crow.md");
            expect(store.sourcePath(note.id)).toBe("other/crow.md");
            expect(store.imageItemByHash(note.id, item.hash)).toEqual(item);
            expect(store.imageLinks(note.id)).toEqual([]);
        } finally {
            store.close();
            rmSync(root, { recursive: true, force: true });
        }
    });

    test("creates and saves links atomically with text revisions", () => {
        const root = mkdtempSync(join(tmpdir(), "notes-image-store-"));
        const store = NotesStore.open(join(root, "notes.db"));
        try {
            const first = [{ path: "a.png", item: "img_first" }];
            const firstItem = { id: "img_first", hash: "a".repeat(64), mime: "image/png", size: 42 };
            const note = store.createWithImages({ title: "test", text: "text\n", author: "user" }, first, undefined, [firstItem]);
            expect(store.imageLinks(note.id)).toEqual(first);
            expect(store.saveWithImages({ id: note.id, baseRev: 1, text: "text\n", author: "user" }, first).rev).toBe(1);
            const second = [{ path: "a.png", item: "img_second" }];
            const secondItem = { id: "img_second", hash: "b".repeat(64), mime: "image/png", size: 43 };
            expect(store.saveWithImages({ id: note.id, baseRev: 1, text: "text\n", author: "user" }, second, undefined, [secondItem]).rev).toBe(1);
            expect(store.revision(note.id, 1)).toBe("text\n");
            expect(store.imageLinks(note.id)).toEqual(second);
            expect(() => store.saveWithImages({ id: note.id, baseRev: 1, text: "changed", author: "user" }, [second[0]!, second[0]!])).toThrow();
            expect(store.read(note.id)?.headRev).toBe(1);
            expect(store.read(note.id)?.text).toBe("text\n");
            expect(store.imageLinks(note.id)).toEqual(second);
        } finally {
            store.close();
            rmSync(root, { recursive: true, force: true });
        }
    });
});
