import { expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { NotesStore } from "../../../extensions/notes/store.ts";
import type { DiscoveryNote } from "../../../extensions/notes/types.ts";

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

test("folder paths, tree entries, folder moves and title filters persist in the store", () => {
    const dir = mkdtempSync(join(tmpdir(), "notes-discovery-tree-"));
    const db = join(dir, "notes.db");
    let store = NotesStore.open(db);
    try {
        const projects = store.library({ action: "createFolder", title: "Projects" }) as { id: string };
        const reef = store.library({ action: "createFolder", folder: projects.id, title: "Reef" }) as { id: string };
        const charts = store.library({ action: "createFolder", folder: reef.id, title: "Charts" }) as { id: string };
        const survey = store.create({ title: "Reef survey", text: "Blue clay on the second cast.", author: "person" });
        const loose = store.create({ title: "Loose note", text: "Unfiled crow.", author: "person" });
        store.library({ action: "moveNote", id: survey.id, folder: charts.id });
        expect(store.library({ action: "path", folder: charts.id })).toEqual([
            { id: projects.id, title: "Projects", parent: null },
            { id: reef.id, title: "Reef", parent: projects.id },
            { id: charts.id, title: "Charts", parent: reef.id },
        ]);
        expect(store.library({ action: "path" })).toEqual([]);
        expect(store.library({ action: "folders", folder: reef.id })).toEqual([{ id: charts.id, title: "Charts", hasChildren: true }]);
        expect(store.library({ action: "entries" })).toEqual([
            { id: projects.id, title: "Projects", kind: "folder", hasChildren: true },
            { id: loose.id, title: "Loose note", kind: "note", hasChildren: false },
        ]);
        expect(store.library({ action: "entries", folder: charts.id })).toEqual([
            { id: survey.id, title: "Reef survey", kind: "note", hasChildren: false },
        ]);
        expect(() => store.library({ action: "moveFolder", folder: projects.id, parent: charts.id })).toThrow("A folder cannot move into itself");
        expect(() => store.library({ action: "moveFolder", folder: reef.id, parent: reef.id })).toThrow("A folder cannot move into itself");
        expect(() => store.library({ action: "moveFolder", folder: charts.id, parent: null, from: projects.id })).toThrow("Folder moved elsewhere");
        store.library({ action: "createFolder", title: "Charts" });
        expect(() => store.library({ action: "moveFolder", folder: charts.id, parent: null })).toThrow("A folder with that name already exists here");
        expect(() => store.library({ action: "renameFolder", folder: reef.id, title: "projects" })).not.toThrow();
        expect(() => store.library({ action: "createFolder", folder: projects.id, title: "PROJECTS" })).toThrow("A folder with that name already exists here");
        store.library({ action: "moveFolder", folder: charts.id, parent: projects.id, from: reef.id });
        const drift = store.create({ title: "Drift log", text: "Kelp line.", author: "person" });
        expect(() => store.library({ action: "moveNote", id: drift.id, folder: reef.id, from: charts.id })).toThrow("Note moved elsewhere");
        store.library({ action: "moveNote", id: drift.id, folder: reef.id, from: "" });
        expect(() => store.library({ action: "moveNote", id: drift.id, folder: "", from: "" })).toThrow("Note moved elsewhere");
        store.library({ action: "pin", id: reef.id, kind: "folder", title: "Old reef", value: reef.id });
        store.close();
        store = NotesStore.open(db);
        expect(store.library({ action: "path", folder: charts.id })).toMatchObject([{ title: "Projects" }, { title: "Charts" }]);
        expect(store.library({ action: "folders", folder: reef.id })).toEqual([]);
        expect(store.library({ action: "entries", folder: reef.id })).toMatchObject([{ title: "Drift log", kind: "note" }]);
        expect(store.library({ action: "pins" })).toEqual([{ id: reef.id, title: "projects", kind: "folder", value: reef.id, snippet: "" }]);
        const found = store.discover({ title: "surv", paths: true });
        expect(found.notes.map((note) => [note.id, note.folder, note.path])).toEqual([[survey.id, charts.id, "Projects / Charts"]]);
        expect(store.discover({ query: "clay", title: "loose" }).notes).toEqual([]);
        expect(store.discover({ query: "crow", title: "loose" }).notes.map((note) => note.id)).toEqual([loose.id]);
        expect(store.discover({ query: "crow" }).notes[0]).toMatchObject({ folder: null });
        expect(store.discover({ query: "crow" }).notes[0]!.path).toBeUndefined();
    } finally {
        store.close();
        rmSync(dir, { recursive: true, force: true });
    }
});

test("tree entry pages list folders before notes across the page boundary", () => {
    const dir = mkdtempSync(join(tmpdir(), "notes-discovery-entries-"));
    const store = NotesStore.open(join(dir, "notes.db"));
    try {
        for (let i = 0; i < 52; i++) store.library({ action: "createFolder", title: `Folder ${String(i).padStart(2, "0")}` });
        for (const title of ["b note", "A note", "c note"]) store.create({ title, text: title, author: "person" });
        const first = store.library({ action: "entries" }) as { title: string; kind: string }[];
        expect(first).toHaveLength(51);
        expect(first.every((entry) => entry.kind === "folder")).toBe(true);
        const second = store.library({ action: "entries", offset: 50 }) as { title: string }[];
        expect(second.map((entry) => entry.title)).toEqual(["Folder 50", "Folder 51", "A note", "b note", "c note"]);
        const third = store.library({ action: "entries", offset: 53 }) as { title: string }[];
        expect(third.map((entry) => entry.title)).toEqual(["b note", "c note"]);
    } finally {
        store.close();
        rmSync(dir, { recursive: true, force: true });
    }
});

test("large and small folder listings page in the same order under every sort", () => {
    const dir = mkdtempSync(join(tmpdir(), "notes-discovery-plans-"));
    const store = NotesStore.open(join(dir, "notes.db"));
    try {
        const large = (store.library({ action: "createFolder", title: "Large" }) as { id: string }).id;
        const small = (store.library({ action: "createFolder", title: "Small" }) as { id: string }).id;
        const members = new Map<string, string[]>([[large, []], [small, []]]);
        for (let i = 0; i < 200; i++) {
            const note = store.create({ title: `n${(i * 37) % 200}`, text: "x".repeat(i % 13), author: "person" });
            const folder = i % 20 === 0 ? small : i % 4 === 0 ? null : large;
            if (folder) {
                store.library({ action: "moveNote", id: note.id, folder });
                members.get(folder)!.push(note.id);
            }
            if (i % 3 !== 0) store.library({ action: "tag", id: note.id, tag: "odd" });
        }
        const compare: Record<string, (a: DiscoveryNote, b: DiscoveryNote) => number> = {
            titleAsc: (a, b) => (a.title < b.title ? -1 : a.title > b.title ? 1 : a.id < b.id ? -1 : 1),
            sizeDesc: (a, b) => b.bytes - a.bytes || (a.id < b.id ? 1 : -1),
            relevance: (a, b) => b.updatedAt - a.updatedAt || (a.id < b.id ? 1 : -1),
        };
        for (const folder of [large, small]) {
            for (const [sort, order] of Object.entries(compare)) {
                for (const include of [undefined, ["odd"]]) {
                    const seen: DiscoveryNote[] = [];
                    let offset: number | null = 0;
                    while (offset !== null) {
                        const page = store.discover({ folder, sort, offset, include }) as { notes: DiscoveryNote[]; nextOffset: number | null };
                        seen.push(...page.notes);
                        offset = page.nextOffset;
                    }
                    expect(seen.map((note) => note.id)).toEqual([...seen].sort(order).map((note) => note.id));
                    expect(new Set(seen.map((note) => note.id))).toEqual(new Set(members.get(folder)!.filter((id) => !include || seen.some((note) => note.id === id))));
                    if (!include) expect(seen).toHaveLength(members.get(folder)!.length);
                }
            }
        }
    } finally {
        store.close();
        rmSync(dir, { recursive: true, force: true });
    }
});

test("pins keep the order they were pinned in and carry the opening text of a note, cut at a word, and the introduction of a folder", () => {
    const dir = mkdtempSync(join(tmpdir(), "notes-pin-snippet-"));
    const store = NotesStore.open(join(dir, "notes.db"));
    try {
        const long = store.create({ title: "Harbor", text: "Tides ".repeat(50), author: "person" });
        const folder = store.library({ action: "createFolder", title: "Charts" }) as { id: string };
        store.library({ action: "intro", folder: folder.id, value: "Survey charts for the reef." });
        store.library({ action: "pin", id: long.id, kind: "note", title: "Harbor", value: long.id });
        store.library({ action: "pin", id: folder.id, kind: "folder", title: "Charts", value: folder.id });
        store.library({ action: "pin", id: "q", kind: "search", title: "Query", value: "{}" });
        store.library({ action: "pin", id: long.id, kind: "note", title: "Harbor", value: long.id });
        const pins = store.library({ action: "pins" }) as { title: string; snippet: string }[];
        expect(pins.map((pin) => [pin.title, pin.snippet.length])).toEqual([["Harbor", 120], ["Charts", 27], ["Query", 0]]);
        expect(pins[0]!.snippet).toBe(`${"Tides ".repeat(20).trimEnd()}…`);
        expect(pins[1]!.snippet).toBe("Survey charts for the reef.");
    } finally {
        store.close();
        rmSync(dir, { recursive: true, force: true });
    }
});

test("discovery reports pinned notes and folders and resolves a note's folder path", () => {
    const dir = mkdtempSync(join(tmpdir(), "notes-discovery-pins-"));
    const store = NotesStore.open(join(dir, "notes.db"));
    try {
        const outer = store.library({ action: "createFolder", title: "Projects" }) as { id: string };
        const inner = store.library({ action: "createFolder", folder: outer.id, title: "Reef" }) as { id: string };
        const note = store.create({ title: "Reef survey", text: "Clay.", author: "person" });
        const loose = store.create({ title: "Loose", text: "Crow.", author: "person" });
        store.library({ action: "moveNote", id: note.id, folder: inner.id });
        store.library({ action: "pin", id: note.id, kind: "note", title: note.title, value: note.id });
        store.library({ action: "pin", id: outer.id, kind: "folder", title: "Projects", value: outer.id });
        expect(store.library({ action: "folders", folder: null, pinned: true })).toEqual([
            { id: outer.id, title: "Projects", hasChildren: true, pinned: true },
        ]);
        expect(store.library({ action: "entries", folder: null, pinned: true })).toEqual([
            { id: outer.id, title: "Projects", kind: "folder", hasChildren: true, pinned: true },
            { id: loose.id, title: "Loose", kind: "note", hasChildren: false, pinned: false },
        ]);
        expect((store.discover({ folder: inner.id, pinned: true }).notes[0] as { pinned?: boolean }).pinned).toBe(true);
        expect(store.library({ action: "notePath", id: note.id })).toEqual([
            { id: outer.id, title: "Projects", parent: null },
            { id: inner.id, title: "Reef", parent: outer.id },
        ]);
        expect(store.library({ action: "notePath", id: loose.id })).toEqual([]);
    } finally {
        store.close();
        rmSync(dir, { recursive: true, force: true });
    }
});
