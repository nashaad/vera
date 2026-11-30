import { afterEach, describe, expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { migrateNotes } from "../../../extensions/notes/schema.ts";
import { insertBlockImport, prepareBlockImport } from "../../../extensions/notes/store/block-import.ts";

const dirs: string[] = [];
const databases: Database[] = [];
afterEach(() => {
    for (const database of databases.splice(0)) database.close();
    for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function setup(text = "local text\n"): Database {
    const dir = mkdtempSync(join(tmpdir(), "notes-block-import-"));
    dirs.push(dir);
    const db = new Database(join(dir, "notes.sqlite"));
    databases.push(db);
    db.exec("PRAGMA foreign_keys = ON");
    migrateNotes(db);
    db.query("INSERT INTO documents (id, title, kind, head_rev, text, bytes, created_at, updated_at) VALUES ('doc', 'Note', 'markdown', 1, ?, 0, 0, 0)").run(text);
    return db;
}

function input(aliases: string[], deleted: string[], body = "Body ^live\n"): string {
    return `---\nvera-block-aliases: ${JSON.stringify(aliases)}\nvera-deleted-blocks: ${JSON.stringify(deleted)}\n---\n${body}`;
}

function rows(db: Database): unknown[] {
    return db.query("SELECT id, kind, target, rev FROM block_ids WHERE doc = 'doc' ORDER BY id").all();
}

describe("block metadata import", () => {
    test("imports safe records in the caller transaction and drops source revisions", () => {
        const db = setup();
        db.transaction(() => {
            const prepared = prepareBlockImport(db, undefined, input(["old = live"], ["gone rev 9"]));
            expect(prepared.warnings).toEqual([]);
            expect(prepared.text).toBe("---\n---\nBody ^live\n");
            insertBlockImport(db, "doc", prepared.metadata);
        }).immediate();
        expect(rows(db)).toEqual([
            { id: "gone", kind: "deleted", target: null, rev: null },
            { id: "old", kind: "alias", target: "live", rev: null },
        ]);
    });

    test("keeps identical historical records unchanged", () => {
        const db = setup();
        db.exec("INSERT INTO block_ids VALUES ('doc', 'old', 'alias', 'live', 7), ('doc', 'gone', 'deleted', NULL, NULL)");
        const prepared = prepareBlockImport(db, "doc", input(["old = live"], ["gone rev 5"]));
        expect(prepared.warnings).toEqual([]);
        insertBlockImport(db, "doc", prepared.metadata);
        expect(rows(db)).toEqual([
            { id: "gone", kind: "deleted", target: null, rev: null },
            { id: "old", kind: "alias", target: "live", rev: 7 },
        ]);
    });

    test("preserves a field conflicting with current or incoming live IDs", () => {
        const db = setup("Local ^local\n");
        for (const id of ["local", "live"]) {
            const text = input([`${id} = target`], ["safe"]);
            const result = prepareBlockImport(db, "doc", text);
            expect(result.text).toContain(`vera-block-aliases: ["${id} = target"]`);
            expect(result.metadata.aliases).toEqual([]);
            expect(result.metadata.deleted).toEqual([{ id: "safe", rev: null }]);
            expect(result.warnings.join()).toContain("vera-block-aliases");
        }
    });

    test("preserves fields conflicting with local historical records", () => {
        const db = setup();
        db.exec("INSERT INTO block_ids VALUES ('doc', 'old', 'alias', 'other', NULL), ('doc', 'gone', 'deleted', NULL, 3)");
        const text = input(["old = live"], ["gone"]);
        const result = prepareBlockImport(db, "doc", text);
        expect(result.text).toBe(text);
        expect(result.metadata).toEqual({ aliases: [], deleted: [] });
        expect(result.warnings).toHaveLength(2);
        insertBlockImport(db, "doc", result.metadata);
        expect(rows(db)).toEqual([
            { id: "gone", kind: "deleted", target: null, rev: 3 },
            { id: "old", kind: "alias", target: "other", rev: null },
        ]);
    });

    test("rejects duplicates, self aliases, cycles and cross-field contradictions", () => {
        const db = setup();
        for (const aliases of [["a = b", "a = b"], ["a = a"], ["a = b", "b = a"]]) {
            const result = prepareBlockImport(db, "doc", input(aliases, []));
            expect(result.metadata.aliases).toEqual([]);
            expect(result.warnings.join()).toContain("vera-block-aliases");
        }
        const duplicate = prepareBlockImport(db, "doc", input([], ["a", "a rev 2"]));
        expect(duplicate.warnings.join()).toContain("vera-deleted-blocks");
        const cross = prepareBlockImport(db, "doc", input(["a = b"], ["a"]));
        expect(cross.metadata).toEqual({ aliases: [], deleted: [] });
        expect(cross.warnings).toHaveLength(2);
        db.exec("INSERT INTO block_ids VALUES ('doc', 'b', 'alias', 'a', NULL)");
        expect(prepareBlockImport(db, "doc", input(["a = b"], [])).warnings.join()).toContain("vera-block-aliases");
    });

    test("handles long alias chains and rejects a cycle", () => {
        const db = setup();
        const aliases = Array.from({ length: 1500 }, (_, index) => `a${index} = ${index === 1499 ? "live" : `a${index + 1}`}`);
        const valid = prepareBlockImport(db, "doc", input(aliases, []));
        expect(valid.metadata.aliases).toHaveLength(1500);
        expect(valid.warnings).toEqual([]);
        aliases[1499] = "a1499 = a0";
        const cyclic = prepareBlockImport(db, "doc", input(aliases, []));
        expect(cyclic.metadata.aliases).toEqual([]);
        expect(cyclic.warnings.join()).toContain("vera-block-aliases");
    });

    test("keeps malformed keys and warns while importing the other key", () => {
        const db = setup();
        const text = '---\nvera-block-aliases: not-json\nvera-deleted-blocks: ["gone"]\n---\nBody\n';
        const result = prepareBlockImport(db, "doc", text);
        expect(result.text).toContain("vera-block-aliases: not-json");
        expect(result.metadata.deleted).toEqual([{ id: "gone", rev: null }]);
        expect(result.warnings.join()).toContain("vera-block-aliases");
    });

    test("rolls back inserted rows with the caller transaction", () => {
        const db = setup();
        expect(() => db.transaction(() => {
            const result = prepareBlockImport(db, "doc", input(["old = live"], []));
            insertBlockImport(db, "doc", result.metadata);
            throw new Error("rollback");
        }).immediate()).toThrow("rollback");
        expect(rows(db)).toEqual([]);
    });
});
