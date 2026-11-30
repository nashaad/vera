import { expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { NotesStore } from "../../../extensions/notes/store.ts";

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
        store.save({ id: joined.id, baseRev: 1, text: "One ^a Two ^b\n", author: "person" });
        expect(store.resolveLink("join", "a")).toMatchObject({ status: "resolved", blockId: "b", note: { id: joined.id } });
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
        store.save({ id: second.id, baseRev: 1, text: "One ^old Two ^new\n", author: "user" });
        const source = store.create({ title: "Map", text: "[[Crow#^old]]", author: "user" });
        expect(store.resolveLink("Crow", "old")).toEqual({ status: "unresolved", reason: "ambiguous" });
        store.save({ id: second.id, baseRev: 2, text: "", author: "user" });
        expect(store.resolveLink("Crow", "old")).toEqual({ status: "unresolved", reason: "ambiguous" });
        expect(raw.query<{ kind: string }, [string, string]>("SELECT kind FROM block_ids WHERE doc = ? AND id = ?").get(second.id, "new")?.kind).toBe("deleted");
        store.delete(first.id);
        expect(store.resolveLink("Crow", "old")).toMatchObject({ status: "deleted", blockId: "new" });
        store.save({ id: source.id, baseRev: 1, text: "No links", author: "user" });
        expect(raw.query("SELECT 1 FROM block_ids WHERE doc = ? AND id = ?").get(second.id, "new")).toBeNull();
    } finally {
        raw.close();
        store.close();
        rmSync(dir, { recursive: true, force: true });
    }
});
