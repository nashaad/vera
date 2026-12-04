import { expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { NotesStore } from "../../../extensions/notes/store.ts";

test("conflict membership generation survives migration, changes and rollback", () => {
    const root = mkdtempSync(join(tmpdir(), "notes-conflict-version-"));
    const path = join(root, "notes.db");
    let store = NotesStore.open(path);
    const note = store.create({ title: "Crow", text: "crow", author: "person" });
    const other = store.create({ title: "Map", text: "map", author: "person" });
    store.close();
    let db = new Database(path);
    try {
        db.exec(`DROP TRIGGER conflicts_membership_insert; DROP TRIGGER conflicts_membership_update;
            DROP INDEX conflicts_doc_generation; ALTER TABLE conflicts DROP COLUMN membership_generation;
            PRAGMA user_version = 5`);
        const insert = db.query(`INSERT INTO conflicts (doc, rev, kept, base, mine, author, state, created_at)
            VALUES (?, 1, 'crow', 'crow', 'draft', 'person', ?, 1)`);
        insert.run(note.id, "open");
        insert.run(note.id, "folded");
        db.close();
        store = NotesStore.open(path);
        db = new Database(path);
        const version = () => store.headState(note.id).conflict_version;
        expect(version()).toBe("0");
        const rows = db.query<{ id: number }, [string]>("SELECT id FROM conflicts WHERE doc = ? ORDER BY id").all(note.id);
        const update = db.query("UPDATE conflicts SET state = ? WHERE id = ?");
        update.run("folded", rows[0]!.id);
        expect(version()).toBe("1");
        update.run("open", rows[0]!.id);
        expect(version()).toBe("2");
        update.run("open", rows[1]!.id);
        expect(version()).toBe("3");
        db.query("UPDATE conflicts SET mine = 'new draft' WHERE id = ?").run(rows[1]!.id);
        expect(version()).toBe("3");
        db.exec("BEGIN");
        update.run("theirs", rows[1]!.id);
        expect(db.query<{ generation: number }, [string]>("SELECT max(membership_generation) AS generation FROM conflicts WHERE doc = ?").get(note.id)?.generation).toBe(4);
        db.exec("ROLLBACK");
        expect(version()).toBe("3");
        update.run("theirs", rows[1]!.id);
        expect(version()).toBe("4");
        expect(store.headState(other.id).conflict_version).toBe("0");
        const plan = db.query<{ detail: string }, [string]>("EXPLAIN QUERY PLAN SELECT max(membership_generation) FROM conflicts WHERE doc = ?").all(note.id);
        expect(plan.map(row => row.detail).join(" ")).toContain("conflicts_doc_generation");
        db.close();
        store.close();
        store = NotesStore.open(path);
        db = new Database(path);
        expect(version()).toBe("4");
        db.query(`INSERT INTO conflicts (doc, rev, kept, base, mine, author, state, created_at)
            VALUES (?, 1, 'crow', 'crow', 'draft', 'person', 'open', 1)`).run(note.id);
        expect(version()).toBe("5");
        db.query("UPDATE conflicts SET folded_into = ? WHERE id = ?").run(rows[1]!.id, rows[0]!.id);
        expect(version()).toBe("6");
        db.query("UPDATE conflicts SET folded_into = NULL WHERE id = ?").run(rows[0]!.id);
        expect(version()).toBe("7");
        db.query("UPDATE conflicts SET membership_generation = 9223372036854775807 WHERE id = ?").run(rows[0]!.id);
        expect(version()).toBe("9223372036854775807");
        expect(() => db.query("UPDATE conflicts SET state = 'theirs' WHERE id = ?").run(rows[0]!.id)).toThrow("conflict generation exhausted");
        expect(version()).toBe("9223372036854775807");
    } finally {
        db.close();
        store.close();
        rmSync(root, { recursive: true, force: true });
    }
});
