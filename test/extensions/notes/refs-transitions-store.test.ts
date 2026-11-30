import { expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { NotesStore } from "../../../extensions/notes/store.ts";
import { pruneDeletedIds } from "../../../extensions/notes/store/refs.ts";

test("unresolved targets and duplicate titles re-resolve without editing the source", () => {
    const dir = mkdtempSync(join(tmpdir(), "notes-ref-transitions-"));
    const path = join(dir, "notes.db");
    const store = NotesStore.open(path);
    const raw = new Database(path);
    try {
        store.create({ title: "Map", text: "[[Crow]]\n[[Crow#^one]]", author: "person" });
        const targets = () => raw.query<{ to_doc: string | null }, []>(
            "SELECT refs.to_doc FROM ref_targets LEFT JOIN refs ON refs.source_ref = ref_targets.id ORDER BY ref_targets.from_line",
        ).all().map((row) => row.to_doc);
        expect(targets()).toEqual([null, null]);
        const first = store.create({ title: "Crow", text: "one ^one", author: "person" });
        expect(targets()).toEqual([first.id, first.id]);
        const second = store.create({ title: "crow", text: "two ^two", author: "person" });
        expect(targets()).toEqual([null, first.id]);
        store.rename(second.id, "Other");
        expect(targets()).toEqual([first.id, first.id]);
        store.delete(first.id);
        expect(targets()).toEqual([null, null]);
        const unicode = store.create({ title: "Étoile", text: "star ^star", author: "person" });
        expect(store.resolveLink("éTOILE")).toMatchObject({ status: "resolved", note: { id: unicode.id } });
        expect(store.resolveLink("e\u0301TOILE")).toMatchObject({ status: "resolved", note: { id: unicode.id } });
        store.create({ title: "étoile", text: "other ^other", author: "person" });
        expect(store.resolveLink("ÉTOILE")).toEqual({ status: "unresolved", reason: "ambiguous" });
        expect(store.resolveLink("ÉTOILE", "star")).toMatchObject({ status: "resolved", note: { id: unicode.id } });
        const joined = store.create({ title: "Join", text: "One ^a\nTwo ^b\n", author: "person" });
        store.create({ title: "Join reference", text: "[[Join#^a]]", author: "person" });
        store.save({ id: joined.id, baseRev: 1, text: "One ^a Two ^b\n", author: "person" });
        expect(store.resolveLink("join", "a")).toMatchObject({ status: "resolved", blockId: "b", note: { id: joined.id } });
    } finally {
        raw.close();
        store.close();
        rmSync(dir, { recursive: true, force: true });
    }
});

test("pruning preserves IDs while notes are unindexed or indexing has failed", () => {
    const dir = mkdtempSync(join(tmpdir(), "vera-ref-unindexed-"));
    const path = join(dir, "notes.db");
    const store = NotesStore.open(path);
    const raw = new Database(path);
    try {
        const target = store.create({ title: "Crow", text: "One ^old\nTwo ^new\n", author: "user" });
        store.create({ title: "Map", text: "[[Crow#^old]]", author: "user" });
        raw.exec("PRAGMA foreign_keys = ON; DELETE FROM ref_targets; UPDATE note_index_state SET phase = 'refs', failed = 0");
        store.save({ id: target.id, baseRev: 1, text: "One ^old Two ^new\n", author: "user" });
        store.save({ id: target.id, baseRev: 2, text: "", author: "user" });
        const ids = () => raw.query<{ id: string; kind: string }, [string]>(
            "SELECT id, kind FROM block_ids WHERE doc = ? ORDER BY id",
        ).all(target.id);
        expect(ids()).toEqual([{ id: "new", kind: "deleted" }, { id: "old", kind: "alias" }]);
        raw.exec("CREATE TEMP TABLE notes_ref_prune (doc TEXT PRIMARY KEY)");
        raw.query("INSERT INTO notes_ref_prune VALUES (?)").run(target.id);
        pruneDeletedIds(raw, true);
        expect(ids()).toEqual([{ id: "new", kind: "deleted" }, { id: "old", kind: "alias" }]);
        raw.exec("UPDATE note_index_state SET phase = 'prune', failed = 1");
        raw.query("INSERT INTO notes_ref_prune VALUES (?)").run(target.id);
        pruneDeletedIds(raw, true);
        expect(ids()).toEqual([{ id: "new", kind: "deleted" }, { id: "old", kind: "alias" }]);
    } finally {
        raw.close();
        store.close();
        rmSync(dir, { recursive: true, force: true });
    }
});

test("referenced alias chains survive until their last reference is removed", () => {
    const dir = mkdtempSync(join(tmpdir(), "vera-ref-chain-"));
    const path = join(dir, "notes.db");
    const store = NotesStore.open(path);
    const raw = new Database(path);
    try {
        const target = store.create({ title: "Crow", text: "Live ^end", author: "user" });
        const source = store.create({ title: "Map", text: "[[Crow#^first]]", author: "user" });
        raw.query("INSERT INTO block_ids (doc, id, kind, target) VALUES (?, 'first', 'alias', 'middle'), (?, 'middle', 'alias', 'end'), (?, 'unused', 'alias', 'end')")
            .run(target.id, target.id, target.id);
        store.save({ id: target.id, baseRev: 1, text: "", author: "user" });
        const ids = () => raw.query<{ id: string; kind: string }, [string]>(
            "SELECT id, kind FROM block_ids WHERE doc = ? ORDER BY id",
        ).all(target.id);
        expect(ids()).toEqual([
            { id: "end", kind: "deleted" },
            { id: "first", kind: "alias" },
            { id: "middle", kind: "alias" },
        ]);
        store.save({ id: source.id, baseRev: 1, text: "No links", author: "user" });
        expect(ids()).toEqual([]);
    } finally {
        raw.close();
        store.close();
        rmSync(dir, { recursive: true, force: true });
    }
});

test("ambiguous links retain potentially referenced deleted IDs until the source removes them", () => {
    const dir = mkdtempSync(join(tmpdir(), "vera-ref-ambiguous-"));
    const path = join(dir, "notes.db");
    const store = NotesStore.open(path);
    const raw = new Database(path);
    try {
        const first = store.create({ title: "Crow", text: "Live ^old\n", author: "user" });
        const second = store.create({ title: "Crow", text: "One ^old\nTwo ^new\n", author: "user" });
        const source = store.create({ title: "Map", text: "[[Crow#^old]]", author: "user" });
        store.save({ id: second.id, baseRev: 1, text: "One ^old Two ^new\n", author: "user" });
        raw.query("INSERT INTO block_ids (doc, id, kind, target) VALUES (?, 'other', 'alias', 'unrelated')").run(second.id);
        expect(store.resolveLink("Crow", "old")).toEqual({ status: "unresolved", reason: "ambiguous" });
        store.save({ id: second.id, baseRev: 2, text: "", author: "user" });
        expect(store.resolveLink("Crow", "old")).toEqual({ status: "unresolved", reason: "ambiguous" });
        expect(raw.query("SELECT 1 FROM block_ids WHERE doc = ? AND id = ?").get(second.id, "other")).toBeNull();
        expect(raw.query<{ kind: string }, [string, string]>("SELECT kind FROM block_ids WHERE doc = ? AND id = ?").get(second.id, "old")?.kind).toBe("alias");
        expect(raw.query<{ kind: string }, [string, string]>("SELECT kind FROM block_ids WHERE doc = ? AND id = ?").get(second.id, "new")?.kind).toBe("deleted");
        store.delete(first.id);
        expect(store.resolveLink("Crow", "old")).toMatchObject({ status: "deleted", blockId: "new" });
        store.save({ id: source.id, baseRev: 1, text: "No links", author: "user" });
        expect(raw.query("SELECT 1 FROM block_ids WHERE doc = ? AND id = ?").get(second.id, "new")).toBeNull();
        expect(raw.query("SELECT 1 FROM block_ids WHERE doc = ? AND id = ?").get(second.id, "old")).toBeNull();
    } finally {
        raw.close();
        store.close();
        rmSync(dir, { recursive: true, force: true });
    }
});
