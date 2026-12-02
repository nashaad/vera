import { expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { NotesStore } from "../../../extensions/notes/store.ts";

test("folder scopes, tags, saved searches and sort choices survive store reopen", () => {
    const dir = mkdtempSync(join(tmpdir(), "notes-discovery-"));
    const db = join(dir, "notes.db");
    let store = NotesStore.open(db);
    try {
        const aa = store.create({ title: "Reef", text: "Crow sails over water.", author: "person" });
        const bb = store.create({ title: "Sky", text: "Flying crow in the sky.", author: "person" });
        const folder = store.library({ action: "createFolder", title: "Charts" }) as { id: string };
        store.library({ action: "moveNote", id: aa.id, folder: folder.id });
        store.library({ action: "tag", id: aa.id, tag: "chart" });
        store.library({
            action: "pin",
            id: "chart-query",
            kind: "search",
            title: "Chart search",
            value: JSON.stringify({ folder: folder.id, sort: "titleAsc" }),
        });
        expect(store.discover({ saveSort: "titleDesc" }).notes.map((n) => n.id)).toEqual([bb.id, aa.id]);
        store.close();
        store = NotesStore.open(db);
        expect(store.discover({}).sort).toBe("titleDesc");
        expect(
            store
                .discover({ query: "crow", sort: "titleAsc", include: ["chart"], folder: folder.id })
                .notes.map((n) => n.id),
        ).toEqual([aa.id]);
        expect(
            store.discover({ query: "crow", method: "semantic", exclude: ["chart"] }).notes.map((n) => n.id),
        ).toEqual([bb.id]);
        expect(store.discover({ query: "sky", field: "title", minBytes: 500 }).notes).toEqual([]);
        expect(store.discover({}).sort).toBe("titleDesc");
        store.library({ action: "renameFolder", folder: folder.id, title: "New charts" });
        expect(store.library({ action: "pins" })).toMatchObject([{ title: "Chart search" }]);
        expect(store.discover({ folder: folder.id }).notes.map((n) => n.id)).toEqual([aa.id]);
    } finally {
        store.close();
        rmSync(dir, { recursive: true, force: true });
    }
});
