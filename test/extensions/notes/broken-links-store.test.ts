import { expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { NotesStore } from "../../../extensions/notes/store.ts";

test("broken links are counted and paged by source position across saves", () => {
    const root = mkdtempSync(join(tmpdir(), "vera-broken-links-"));
    const path = join(root, "notes.db");
    const store = NotesStore.open(path);
    const raw = new Database(path);
    try {
        const target = store.create({ title: "Crow", text: "North ^abc123\nSouth\n", author: "user" });
        const text = Array.from({ length: 55 }, () => "[[Crow#^abc123]]").join(" ");
        const source = store.create({ title: "Map", text, author: "user" });
        const removed = store.save({ id: target.id, baseRev: 1, text: "South\n", author: "user" });
        const entry = { fromDoc: source.id, fromId: null, toDoc: target.id, toId: "abc123" };
        expect(removed.broken_links_total).toBe(55);
        expect(removed.broken_links).toEqual(Array(50).fill(entry));
        const first = store.brokenLinks(target.id);
        expect(first.broken_links).toEqual(removed.broken_links);
        expect(first.next_cursor).toEqual({ fromDoc: source.id, fromLine: 0, ordinal: 49 });
        const second = store.brokenLinks(target.id, { after: first.next_cursor!, limit: 500 });
        expect(second.broken_links).toEqual(Array(5).fill(entry));
        expect(second.next_cursor).toBeNull();
        const nextSave = store.save({ id: target.id, baseRev: removed.rev, text: "South\nWest\n", author: "user" });
        expect(nextSave.broken_links).toEqual([]);
        expect(nextSave.broken_links_total).toBe(0);
        expect(store.brokenLinks(target.id, { after: first.next_cursor! }).broken_links).toHaveLength(5);
        store.restoreBlock({ id: target.id, blockId: "abc123", author: "user" });
        expect(store.brokenLinks(target.id)).toEqual({ broken_links: [], next_cursor: null });
        const columns = raw.query<{ name: string; notnull: number }, []>("PRAGMA table_info(refs)").all();
        expect(columns.find(column => column.name === "to_doc")?.notnull).toBe(1);
    } finally {
        raw.close();
        store.close();
        rmSync(root, { recursive: true, force: true });
    }
});

test("broken links are reported by patch like save", () => {
    const root = mkdtempSync(join(tmpdir(), "vera-broken-patch-"));
    const path = join(root, "notes.db");
    const store = NotesStore.open(path);
    try {
        const target = store.create({ title: "Crow", text: "North ^abc123\nSouth\n", author: "user" });
        const source = store.create({ title: "Map", text: "[[Crow#^abc123]]", author: "user" });
        const patched = store.patch({
            id: target.id,
            baseRev: 1,
            author: "user",
            ops: [{ op: "replace", anchor: "North ^abc123\n", text: "" }],
        });
        if (!patched.ok) throw new Error(JSON.stringify(patched));
        expect(patched.broken_links).toEqual([{ fromDoc: source.id, fromId: null, toDoc: target.id, toId: "abc123" }]);
        expect(patched.broken_links_total).toBe(1);
    } finally {
        store.close();
        rmSync(root, { recursive: true, force: true });
    }
});

test("broken links include aliases and disappear when their source is deleted", () => {
    const root = mkdtempSync(join(tmpdir(), "vera-broken-alias-"));
    const store = NotesStore.open(join(root, "notes.db"));
    try {
        const target = store.create({ title: "Crow", text: "One ^old\nTwo ^new\n", author: "user" });
        const source = store.create({ title: "Map", text: "[[Crow#^old]]", author: "user" });
        store.save({ id: target.id, baseRev: 1, text: "One ^old Two ^new\n", author: "user" });
        const removed = store.save({ id: target.id, baseRev: 2, text: "", author: "user" });
        expect(removed.broken_links_total).toBe(1);
        expect(removed.broken_links).toEqual([{ fromDoc: source.id, fromId: null, toDoc: target.id, toId: "old" }]);
        expect(store.brokenLinks(target.id).broken_links).toEqual(removed.broken_links);
        store.delete(source.id);
        expect(store.brokenLinks(target.id).broken_links).toEqual([]);
    } finally {
        store.close();
        rmSync(root, { recursive: true, force: true });
    }
});
