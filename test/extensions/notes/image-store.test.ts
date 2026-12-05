import { describe, expect, test } from "bun:test";
import type { Database, Statement } from "bun:sqlite";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { NotesStore } from "../../../extensions/notes/store.ts";
import { seedLegacyImages } from "./legacy-images.ts";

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
                const item = { id: `img_0${String(i).padStart(25, "0")}`, bytes: Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg"><title>${i}</title></svg>`), mime: "image/svg+xml", paths: ["map.png"] };
                const note = store.create({ title: `Raven ${i}`, text: "[[Harbor]] ![Map](map.png)", author: "user" });
                seedLegacyImages(root, note.id, [item], `Raven ${i}.md`);
                store.save({ id: note.id, baseRev: 1, text: "[[Harbor]]", author: "user" });
                store.restore({ id: note.id, rev: 1, author: "user" });
                lastId = note.id;
                lastItem = item.id;
                if (i === 3) warmed = new Map([...seen].map(([sql, statements]) => [sql, statements.size]));
            }
            expect(prepared.length).toBeGreaterThan(0);
            expect(seen.size).toBe(warmed.size);
            for (const [sql, statements] of seen) expect(statements.size).toBe(warmed.get(sql) ?? 0);
            expect(store.backlinks(harbor.id).backlinks).toHaveLength(35);
            expect(store.linkedImage(lastId, "map.png")?.id).toBe(lastItem);
            store.close();
            for (const statement of prepared) expect(() => statement.get()).toThrow("finalized");
            const reopened = NotesStore.open(path);
            try {
                expect(reopened.linkedImage(lastId, "map.png")?.id).toBe(lastItem);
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
        const database = (store as unknown as { database: Database }).database;
        try {
            const item = { id: "img_01ARZ3NDEKTSV4RRFFQ69G5FAV", bytes: Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"></svg>'), mime: "image/svg+xml", paths: ["a.png"] };
            const note = store.create({ title: "Crow", text: "![a](a.png)", author: "user" });
            seedLegacyImages(root, note.id, [item], "folder/crow.md");
            store.rename(note.id, "Renamed");
            expect(database.query("SELECT source_path FROM documents WHERE id = ?").get(note.id)).toEqual({ source_path: "folder/crow.md" });
            expect(store.linkedImage(note.id, "a.png")?.id).toBe(item.id);
            store.save({ id: note.id, baseRev: 1, text: "text", author: "user" });
            expect(database.query("SELECT source_path FROM documents WHERE id = ?").get(note.id)).toEqual({ source_path: "folder/crow.md" });
            expect(store.linkedImage(note.id, "a.png")).toBeUndefined();
        } finally {
            store.close();
            rmSync(root, { recursive: true, force: true });
        }
    });

});
