import { expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { NotesStore } from "../../../extensions/notes/store.ts";

function memory(): NotesStore {
    return NotesStore.open(":memory:");
}

function note(store: NotesStore, title: string, text: string) {
    return store.create({ title, text, author: "person" });
}

test("rename rewrites plain, heading, block id and label links and adds one revision per note", () => {
    const store = memory();
    try {
        const target = note(store, "Old Title", "# Sec\n\nline ^blk\n");
        const source = note(store, "Source", "[[Old Title]] [[Old Title#Sec]] [[Old Title#^blk]] [[Old Title#Sec|shown]] [[Old Title|shown]]");
        store.rename(target.id, "New Title");
        expect(store.read(source.id)?.text)
            .toBe("[[New Title]] [[New Title#Sec]] [[New Title#^blk]] [[New Title#Sec|shown]] [[New Title|shown]]");
        expect(store.read(source.id)?.headRev).toBe(2);
        expect(store.backlinks(target.id).backlinks.map((row) => row.links)).toEqual([5]);
        expect(store.resolveLink("New Title", "blk")).toMatchObject({ status: "resolved" });
    } finally {
        store.close();
    }
});

test("rename leaves code fences and inline code alone and handles several links in a note", () => {
    const store = memory();
    try {
        const target = note(store, "Old", "x");
        const source = note(store, "Source", "[[Old]] and `[[Old]]` and [[old]]\n\n```\n[[Old]]\n```\n\n[[OLD|x]]");
        store.rename(target.id, "New");
        expect(store.read(source.id)?.text).toBe("[[New]] and `[[Old]]` and [[New]]\n\n```\n[[Old]]\n```\n\n[[New|x]]");
        expect(store.read(source.id)?.headRev).toBe(2);
    } finally {
        store.close();
    }
});

test("rename only touches links to the renamed note", () => {
    const store = memory();
    try {
        const first = note(store, "First", "x");
        const second = note(store, "Second", "y");
        const source = note(store, "Source", "[[First]] [[Second]]");
        store.rename(first.id, "Third");
        expect(store.read(source.id)?.text).toBe("[[Third]] [[Second]]");
        expect(store.read(second.id)?.headRev).toBe(1);
    } finally {
        store.close();
    }
});

test("rename rewrites a link in the renamed note itself", () => {
    const store = memory();
    try {
        const self = note(store, "Loop", "see [[Loop]] and [[loop#Top|me]]");
        store.rename(self.id, "Circle");
        expect(store.read(self.id)).toMatchObject({ title: "Circle", text: "see [[Circle]] and [[Circle#Top|me]]", headRev: 2 });
    } finally {
        store.close();
    }
});

test("rename escapes special characters in the new title", () => {
    const store = memory();
    try {
        const target = note(store, "Old", "x");
        const source = note(store, "Source", "[[Old|label]]");
        store.rename(target.id, "A#B|C");
        expect(store.read(source.id)?.text).toBe("[[A\\#B\\|C|label]]");
        expect(store.resolveLink("A#B|C")).toMatchObject({ status: "resolved" });
    } finally {
        store.close();
    }
});

test("rename to the same title changes nothing", () => {
    const store = memory();
    try {
        const target = note(store, "Same", "x");
        const source = note(store, "Source", "[[Same]]");
        store.rename(target.id, "Same");
        expect(store.read(source.id)).toMatchObject({ text: "[[Same]]", headRev: 1 });
        expect(store.read(target.id)?.headRev).toBe(1);
    } finally {
        store.close();
    }
});

test("rename does not rewrite links that resolved to another note with the same title", () => {
    const store = memory();
    try {
        const first = note(store, "Twin", "one ^a");
        note(store, "Twin", "two ^b");
        const ambiguous = note(store, "Plain", "[[Twin]]");
        const specific = note(store, "Specific", "[[Twin#^a]]");
        store.rename(first.id, "Solo");
        expect(store.read(ambiguous.id)?.text).toBe("[[Twin]]");
        expect(store.read(specific.id)?.text).toBe("[[Solo#^a]]");
    } finally {
        store.close();
    }
});

test("rename rolls back the title and every rewritten note when a rewrite fails", () => {
    const root = mkdtempSync(join(tmpdir(), "notes-rename-links-"));
    const path = join(root, "notes.db");
    const store = NotesStore.open(path);
    const raw = new Database(path);
    try {
        const target = note(store, "Old", "x");
        const first = note(store, "A", "[[Old]]");
        const second = note(store, "B", "[[Old]]");
        raw.exec(`CREATE TRIGGER fail_rewrite BEFORE INSERT ON revisions WHEN NEW.doc = '${second.id}' AND NEW.rev = 2
            BEGIN SELECT RAISE(ABORT, 'rewrite failed'); END`);
        expect(() => store.rename(target.id, "New")).toThrow();
        expect(store.read(target.id)?.title).toBe("Old");
        expect(store.read(first.id)).toMatchObject({ text: "[[Old]]", headRev: 1 });
        expect(store.read(second.id)).toMatchObject({ text: "[[Old]]", headRev: 1 });
        expect(store.backlinks(target.id).backlinks).toHaveLength(2);
    } finally {
        raw.close();
        store.close();
        rmSync(root, { recursive: true, force: true });
    }
});

test("rename rewrites a link inside a table cell with an escaped pipe", () => {
    const store = memory();
    try {
        const target = note(store, "Old", "x");
        const source = note(store, "Source", "| a | b |\n| - | - |\n| [[Old\\|shown]] | z |\n");
        store.rename(target.id, "New");
        expect(store.read(source.id)?.text).toBe("| a | b |\n| - | - |\n| [[New\\|shown]] | z |\n");
    } finally {
        store.close();
    }
});

test("scale: renaming a note linked from 2,000 notes", () => {
    const root = mkdtempSync(join(tmpdir(), "notes-rename-scale-"));
    const store = NotesStore.open(join(root, "notes.db"));
    try {
        const target = note(store, "Hub", "x");
        store.transaction(() => {
            for (let index = 0; index < 2000; index++) note(store, `Spoke ${index}`, `Intro paragraph ${index}.\n\nSee [[Hub]] and [[Hub#Part|part]].\n`);
        });
        const start = performance.now();
        store.rename(target.id, "Center");
        const elapsed = performance.now() - start;
        console.log(`rename with 2000 linking notes: ${elapsed.toFixed(1)} ms`);
        expect(store.backlinks(target.id).backlinks.length).toBeGreaterThan(0);
        expect(store.read(store.backlinks(target.id).backlinks[0]!.id)?.text).toContain("[[Center]]");
    } finally {
        store.close();
        rmSync(root, { recursive: true, force: true });
    }
});
