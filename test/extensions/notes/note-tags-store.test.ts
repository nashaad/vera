import { expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { NotesStore } from "../../../extensions/notes/store.ts";

function withStore(run: (store: NotesStore, reopen: () => NotesStore) => void): void {
    const dir = mkdtempSync(join(tmpdir(), "notes-tags-"));
    const db = join(dir, "notes.db");
    let store = NotesStore.open(db);
    try {
        run(store, () => {
            store.close();
            store = NotesStore.open(db);
            return store;
        });
    } finally {
        store.close();
        rmSync(dir, { recursive: true, force: true });
    }
}

const tag = (store: NotesStore, id: string, value: string) => store.library({ action: "tag", id, tag: value });
const untag = (store: NotesStore, id: string, value: string) => store.library({ action: "untag", id, tag: value });
const tagsOf = (store: NotesStore, id: string) => store.library({ action: "noteTags", id }) as string[];

test("tags added to a note are listed, trimmed and survive reopen", () => {
    withStore((store, reopen) => {
        const note = store.create({ title: "Reef", text: "Blue clay.", author: "person" });
        const other = store.create({ title: "Sky", text: "Crow.", author: "person" });
        tag(store, note.id, "  survey  ");
        tag(store, note.id, "chart");
        tag(store, other.id, "chart");
        expect(tagsOf(store, note.id)).toEqual(["chart", "survey"]);
        expect(tagsOf(store, other.id)).toEqual(["chart"]);
        expect(store.library({ action: "tags", offset: 0 })).toEqual([
            { title: "chart", total: 2 },
            { title: "survey", total: 1 },
        ]);
        store = reopen();
        expect(tagsOf(store, note.id)).toEqual(["chart", "survey"]);
    });
});

test("removing a tag affects only that note and ignores a tag the note lacks", () => {
    withStore(store => {
        const note = store.create({ title: "Reef", text: "Blue clay.", author: "person" });
        const other = store.create({ title: "Sky", text: "Crow.", author: "person" });
        tag(store, note.id, "chart");
        tag(store, other.id, "chart");
        untag(store, note.id, "chart");
        untag(store, note.id, "never-added");
        expect(tagsOf(store, note.id)).toEqual([]);
        expect(tagsOf(store, other.id)).toEqual(["chart"]);
    });
});

test("tags compare without case: a repeat differing in case is not a second tag", () => {
    withStore(store => {
        const note = store.create({ title: "Reef", text: "Blue clay.", author: "person" });
        tag(store, note.id, "Chart");
        tag(store, note.id, "chart");
        tag(store, note.id, "CHART");
        expect(tagsOf(store, note.id)).toEqual(["Chart"]);
        untag(store, note.id, "cHaRt");
        expect(tagsOf(store, note.id)).toEqual([]);
    });
});

test("a repeat of an existing tag is accepted even at the per-note limit", () => {
    withStore(store => {
        const note = store.create({ title: "Reef", text: "Blue clay.", author: "person" });
        for (let i = 0; i < 32; i++) tag(store, note.id, `t${i}`);
        expect(() => tag(store, note.id, "t5")).not.toThrow();
        expect(tagsOf(store, note.id)).toHaveLength(32);
    });
});

test("a note holds at most 32 tags", () => {
    withStore(store => {
        const note = store.create({ title: "Reef", text: "Blue clay.", author: "person" });
        for (let i = 0; i < 32; i++) tag(store, note.id, `t${i}`);
        expect(() => tag(store, note.id, "one-more")).toThrow("A note can have at most 32 tags");
        untag(store, note.id, "t0");
        expect(() => tag(store, note.id, "one-more")).not.toThrow();
        expect(tagsOf(store, note.id)).toHaveLength(32);
    });
});

test("tag text must be 1 to 120 characters after trimming, with no control characters", () => {
    withStore(store => {
        const note = store.create({ title: "Reef", text: "Blue clay.", author: "person" });
        expect(() => tag(store, note.id, "")).toThrow("Invalid tag");
        expect(() => tag(store, note.id, "   ")).toThrow("Invalid tag");
        expect(() => tag(store, note.id, "a\nb")).toThrow("Invalid tag");
        expect(() => tag(store, note.id, "x".repeat(121))).toThrow("Invalid tag");
        expect(() => tag(store, note.id, `  ${"x".repeat(120)}  `)).not.toThrow();
        expect(tagsOf(store, note.id)).toEqual(["x".repeat(120)]);
        expect(() => untag(store, note.id, "")).toThrow("Invalid tag");
    });
});

test("a missing or deleted note refuses tag, untag and noteTags", () => {
    withStore(store => {
        const note = store.create({ title: "Reef", text: "Blue clay.", author: "person" });
        tag(store, note.id, "chart");
        store.delete(note.id);
        expect(() => tag(store, note.id, "survey")).toThrow("Note unavailable");
        expect(() => untag(store, note.id, "chart")).toThrow("Note unavailable");
        expect(() => tagsOf(store, note.id)).toThrow("Note unavailable");
        expect(() => tag(store, "missing", "survey")).toThrow("Note unavailable");
        expect(store.library({ action: "tags", offset: 0 })).toEqual([]);
    });
});

test("include narrows discovery to tagged notes and a nested filters object is refused", () => {
    withStore(store => {
        const tagged = store.create({ title: "Reef", text: "Blue clay.", author: "person" });
        const plain = store.create({ title: "Sky", text: "Crow.", author: "person" });
        tag(store, tagged.id, "idea");
        const ids = (input: Record<string, unknown>) => store.discover(input).notes.map(note => note.id);
        expect(ids({ include: ["idea"] })).toEqual([tagged.id]);
        expect(ids({}).sort()).toEqual([tagged.id, plain.id].sort());
        expect(() => store.discover({ filters: { include: ["idea"] } })).toThrow();
    });
});
