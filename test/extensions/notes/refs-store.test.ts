import { expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { NotesStore } from "../../../extensions/notes/store.ts";
import { indexNotesBatch } from "../../../extensions/notes/store/indexing.ts";

test("references migrate, resolve duplicates by block, and follow writes", () => {
    const dir = mkdtempSync(join(tmpdir(), "notes-refs-"));
    const path = join(dir, "notes.db");
    let store = NotesStore.open(path);
    const first = store.create({ title: "Crow", text: "first ^first", author: "person" });
    const source = store.create({ title: "Map", text: "[[crow#^first]] ^source", author: "person", now: 10 });
    store.close();
    const raw = new Database(path);
    raw.exec("DROP TABLE refs; DROP TABLE ref_targets; DROP TABLE note_titles; DROP TABLE note_index_state; PRAGMA user_version = 3");
    raw.close();
    store = NotesStore.open(path);
    const inspect = new Database(path);
    try {
        inspect.exec("PRAGMA foreign_keys = ON");
        while (indexNotesBatch(inspect)) {}
        const refs = () => inspect.query<{ from_doc: string; from_id: string; to_doc: string; to_id: string }, []>("SELECT from_doc, from_id, to_doc, to_id FROM refs").all();
        expect(refs()).toEqual([{ from_doc: source.id, from_id: "source", to_doc: first.id, to_id: "first" }]);
        const second = store.create({ title: "CROW", text: "second ^second", author: "person" });
        expect(store.resolveLink("crow")).toEqual({ status: "unresolved", reason: "ambiguous" });
        expect(store.resolveLink("crow", "first")).toMatchObject({ status: "resolved", note: { id: first.id }, line: 0 });
        expect(store.resolveLink("crow", "second")).toMatchObject({ status: "resolved", note: { id: second.id } });
        expect(store.resolveLink("crow", "absent")).toEqual({ status: "unresolved", reason: "ambiguous" });
        const other = store.create({ title: "More", text: "[[Crow#^first]]\n[[Crow#^first]]", author: "person", now: 20 });
        const page = store.backlinks(first.id, { limit: 1 });
        expect(page.backlinks).toMatchObject([{ id: other.id, paragraph: 0, text: "[[Crow#^first]]" }]);
        expect(page.nextCursor).toEqual({ updatedAt: 20, id: other.id, line: 0 });
        expect(store.backlinks(first.id, { limit: 1, cursor: page.nextCursor! }).backlinks)
            .toMatchObject([{ id: other.id, paragraph: 1 }]);
        store.delete(other.id);
        const saved = store.save({ id: first.id, baseRev: 1, text: "", author: "person" });
        expect(saved.broken_links).toEqual([{ fromDoc: source.id, fromId: "source", toDoc: first.id, toId: "first" }]);
        expect(saved.broken_links_total).toBe(1);
        expect(store.resolveLink("crow", "first")).toMatchObject({ status: "deleted", rev: saved.rev });
        expect(store.restoreBlock({ id: first.id, blockId: "first", author: "editor:crow" })).toMatchObject({ rev: saved.rev + 1 });
        expect(store.read(first.id)?.text).toBe("first ^first");
        expect(store.history(first.id).revisions[0]).toMatchObject({ kind: "restore", author: "editor:crow" });
        store.save({ id: first.id, baseRev: saved.rev + 1, text: "", author: "person" });
        store.save({ id: source.id, baseRev: 1, text: "no link", author: "person" });
        expect(inspect.query("SELECT * FROM block_ids WHERE kind = 'deleted'").all()).toEqual([]);
    } finally {
        inspect.close();
        store.close();
        rmSync(dir, { recursive: true, force: true });
    }
});
