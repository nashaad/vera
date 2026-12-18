import { Database } from "bun:sqlite";
import { expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { NotesStore } from "../../../extensions/notes/store.ts";
import { NotesRefusal } from "../../../extensions/notes/store/refusal.ts";
import type { DiscoverySort } from "../../../extensions/notes/discovery-sort.ts";

function withStore(run: (store: NotesStore, reopen: () => NotesStore, path: string) => void): void {
    const dir = mkdtempSync(join(tmpdir(), "notes-sort-modes-"));
    const path = join(dir, "notes.db");
    let store = NotesStore.open(path);
    try {
        run(store, () => {
            store.close();
            store = NotesStore.open(path);
            return store;
        }, path);
    } finally {
        store.close();
        rmSync(dir, { recursive: true, force: true });
    }
}

// The store sets the timestamps it is given at create; a later edit date is written directly.
function setDates(path: string, id: string, updated: number, created: number): void {
    const raw = new Database(path);
    try {
        raw.query("UPDATE documents SET updated_at=?, created_at=? WHERE id=?").run(updated, created, id);
    } finally {
        raw.close();
    }
}

function tag(store: NotesStore, id: string, value: string): void {
    store.library({ action: "tag", id, tag: value });
}

function pin(store: NotesStore, id: string, title: string, kind: string, value: string): void {
    store.library({ action: "pin", id, title, kind, value });
}

interface Fixture {
    readonly a: string;
    readonly b: string;
    readonly c: string;
    readonly d: string;
    readonly work: string;
}

// Alpha is 10 bytes, bravo 30, Charlie 20. Delta is deleted after it is pinned.
function fixture(store: NotesStore, path: string): Fixture {
    const a = store.create({ title: "Alpha", text: "x".repeat(10), author: "person", now: 100 });
    const b = store.create({ title: "bravo", text: "x".repeat(30), author: "person", now: 200 });
    const c = store.create({ title: "Charlie", text: "x".repeat(20), author: "person", now: 300 });
    const d = store.create({ title: "Delta", text: "x".repeat(500), author: "person", now: 400 });
    setDates(path, a.id, 300, 100);
    setDates(path, b.id, 100, 200);
    setDates(path, c.id, 200, 300);
    setDates(path, d.id, 400, 400);
    tag(store, a.id, "beta");
    tag(store, a.id, "echo");
    tag(store, b.id, "alpha");
    tag(store, b.id, "echo");
    tag(store, c.id, "charlie");
    tag(store, d.id, "delta");
    tag(store, d.id, "echo");
    const work = store.library({ action: "createFolder", title: "Work" }) as { id: string };
    pin(store, b.id, "bravo", "note", b.id);
    pin(store, work.id, "Work", "folder", work.id);
    pin(store, c.id, "Charlie", "note", c.id);
    pin(store, "zed", "Zed search", "search", "{}");
    pin(store, a.id, "Alpha", "note", a.id);
    pin(store, d.id, "Delta", "note", d.id);
    store.delete(d.id, 500);
    return { a: a.id, b: b.id, c: c.id, d: d.id, work: work.id };
}

function tagTitles(store: NotesStore, sort?: DiscoverySort): string[] {
    if (sort) store.discover({ saveSort: sort });
    return (store.library({ action: "tags", sorted: true }) as { title: string }[]).map((row) => row.title);
}

function pinTitles(store: NotesStore, sort?: DiscoverySort): string[] {
    if (sort) store.discover({ saveSort: sort });
    return (store.library({ action: "pins", sorted: true }) as { title: string }[]).map((row) => row.title);
}

test("@core tags follow every saved sort and leave out the deleted note's tags", () => {
    withStore((store, _reopen, path) => {
        fixture(store, path);
        expect(tagTitles(store, "relevance")).toEqual(["alpha", "beta", "charlie", "echo"]);
        expect(tagTitles(store, "titleAsc")).toEqual(["alpha", "beta", "charlie", "echo"]);
        expect(tagTitles(store, "titleDesc")).toEqual(["echo", "charlie", "beta", "alpha"]);
        expect(tagTitles(store, "sizeDesc")).toEqual(["echo", "alpha", "beta", "charlie"]);
        expect(tagTitles(store, "sizeAsc")).toEqual(["alpha", "beta", "charlie", "echo"]);
        expect(tagTitles(store, "modifiedDesc")).toEqual(["beta", "echo", "charlie", "alpha"]);
        expect(tagTitles(store, "modifiedAsc")).toEqual(["alpha", "charlie", "beta", "echo"]);
        expect(tagTitles(store, "createdDesc")).toEqual(["charlie", "alpha", "echo", "beta"]);
        expect(tagTitles(store, "createdAsc")).toEqual(["beta", "alpha", "echo", "charlie"]);
    });
});

test("@core pins follow every saved sort with notes first for value sorts", () => {
    withStore((store, _reopen, path) => {
        fixture(store, path);
        expect(pinTitles(store, "relevance")).toEqual(["bravo", "Work", "Charlie", "Zed search", "Alpha", "Delta"]);
        expect(pinTitles(store, "titleAsc")).toEqual(["Alpha", "bravo", "Charlie", "Delta", "Work", "Zed search"]);
        expect(pinTitles(store, "titleDesc")).toEqual(["Zed search", "Work", "Delta", "Charlie", "bravo", "Alpha"]);
        expect(pinTitles(store, "sizeDesc")).toEqual(["bravo", "Charlie", "Alpha", "Delta", "Work", "Zed search"]);
        expect(pinTitles(store, "sizeAsc")).toEqual(["Alpha", "Charlie", "bravo", "Delta", "Work", "Zed search"]);
        expect(pinTitles(store, "modifiedDesc")).toEqual(["Alpha", "Charlie", "bravo", "Delta", "Work", "Zed search"]);
        expect(pinTitles(store, "modifiedAsc")).toEqual(["bravo", "Charlie", "Alpha", "Delta", "Work", "Zed search"]);
        expect(pinTitles(store, "createdDesc")).toEqual(["Charlie", "bravo", "Alpha", "Delta", "Work", "Zed search"]);
        expect(pinTitles(store, "createdAsc")).toEqual(["Alpha", "bravo", "Charlie", "Delta", "Work", "Zed search"]);
    });
});

test("without sorted, tags stay A to Z and pins stay in pin order whatever is saved", () => {
    withStore((store, _reopen, path) => {
        fixture(store, path);
        store.discover({ saveSort: "titleDesc" });
        expect((store.library({ action: "tags" }) as { title: string }[]).map((row) => row.title))
            .toEqual(["alpha", "beta", "charlie", "echo"]);
        expect((store.library({ action: "pins" }) as { title: string }[]).map((row) => row.title))
            .toEqual(["bravo", "Work", "Charlie", "Zed search", "Alpha", "Delta"]);
    });
});

test("a sorted flag other than true is refused", () => {
    withStore((store) => {
        for (const action of ["tags", "pins"]) {
            for (const sorted of [false, "true", 1, null]) {
                expect(() => store.library({ action, sorted })).toThrow(NotesRefusal);
            }
        }
    });
});

test("tags and pins keep the saved sort order after the store is closed and reopened", () => {
    withStore((store, reopen, path) => {
        fixture(store, path);
        store.discover({ saveSort: "sizeDesc" });
        const before = [tagTitles(store), pinTitles(store)];
        store = reopen();
        expect([tagTitles(store), pinTitles(store)]).toEqual(before);
        expect(tagTitles(store)).toEqual(["echo", "alpha", "beta", "charlie"]);
        expect(pinTitles(store)).toEqual(["bravo", "Charlie", "Alpha", "Delta", "Work", "Zed search"]);
    });
});

test("tags page through 51 and 9 with no repeats or gaps when every count is equal", () => {
    withStore((store) => {
        const names = Array.from({ length: 60 }, (_, index) => `t${String(index).padStart(2, "0")}`);
        for (const name of names) {
            const note = store.create({ title: name, text: "same", author: "person" });
            tag(store, note.id, name);
        }
        store.discover({ saveSort: "sizeDesc" });
        const first = store.library({ action: "tags", sorted: true, offset: 0 }) as { title: string }[];
        const second = store.library({ action: "tags", sorted: true, offset: 51 }) as { title: string }[];
        expect(first).toHaveLength(51);
        expect(second).toHaveLength(9);
        expect([...first, ...second].map((row) => row.title)).toEqual(names);
    });
});

test("pins page through 51 and 9 with no repeats or gaps when every name is a tie", () => {
    withStore((store) => {
        const names = Array.from({ length: 60 }, (_, index) => `f${String(index).padStart(2, "0")}`);
        for (const name of names) {
            const folder = store.library({ action: "createFolder", title: name }) as { id: string };
            pin(store, folder.id, name, "folder", folder.id);
        }
        store.discover({ saveSort: "modifiedDesc" });
        const first = store.library({ action: "pins", sorted: true, offset: 0 }) as { title: string }[];
        const second = store.library({ action: "pins", sorted: true, offset: 51 }) as { title: string }[];
        expect(first).toHaveLength(51);
        expect(second).toHaveLength(9);
        expect([...first, ...second].map((row) => row.title)).toEqual(names);
    });
});
