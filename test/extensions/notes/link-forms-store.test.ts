import { expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { NotesStore } from "../../../extensions/notes/store.ts";
import { indexNotesBatch } from "../../../extensions/notes/store/indexing.ts";
import { encodeTablePipes } from "@corvines/markdown-editor/table";

test("file-backed refs and backlinks preserve link forms", () => {
    const root = mkdtempSync(join(tmpdir(), "notes-link-forms-"));
    const path = join(root, "original", "notes.db");
    let original = NotesStore.open(path);
    const raw = new Database(path);
    try {
        raw.exec("PRAGMA foreign_keys = ON");
        while (indexNotesBatch(raw)) {}
        const target = original.create({ title: "Crow#Chart|Map", text: "# Deck\r\n\r\nTreasure ^kept\r\n", author: "person" });
        raw.query("INSERT INTO block_ids (doc, id, kind, target, rev) VALUES (?, 'old', 'alias', 'kept', 1)").run(target.id);
        const body = [
            "[[Crow\\#Chart\\|Map|map]]",
            "[[Crow\\#Chart\\|Map#Deck]]",
            "[[Crow\\#Chart\\|Map#Deck|deck label]]",
            "[[Crow\\#Chart\\|Map#^old|old label]]",
            "[[Crow\\#Chart\\|Map#Missing]]",
        ].join("\r\n");
        const source = original.create({ title: "Source", text: "draft", author: "person" });
        original.save({ id: source.id, baseRev: 1, text: body, author: "person" });
        const refs = () => raw.query("SELECT from_line, to_doc, to_id FROM refs WHERE from_doc = ? ORDER BY ordinal").all(source.id);
        expect(refs()).toEqual([
            { from_line: 0, to_doc: target.id, to_id: null },
            { from_line: 1, to_doc: target.id, to_id: null },
            { from_line: 2, to_doc: target.id, to_id: null },
            { from_line: 3, to_doc: target.id, to_id: "old" },
            { from_line: 4, to_doc: target.id, to_id: null },
        ]);
        expect(original.backlinks(target.id).backlinks.map(row => [row.paragraph, row.links])).toEqual([[0, 5]]);
        original.close();
        original = NotesStore.open(path);
        expect(original.read(source.id)?.text).toBe(body);
        expect(original.backlinks(target.id).backlinks.map(row => [row.paragraph, row.links])).toEqual([[0, 5]]);

        expect(original.resolveLink("Crow#Chart|Map", "old")).toMatchObject({ status: "resolved", blockId: "kept" });
        original.rename(target.id, "Renamed");
        expect(original.read(source.id)?.text).toBe([
            "[[Renamed|map]]", "[[Renamed#Deck]]", "[[Renamed#Deck|deck label]]", "[[Renamed#^old|old label]]", "[[Renamed#Missing]]",
        ].join("\r\n"));
        expect(original.backlinks(target.id).backlinks.map(row => [row.paragraph, row.links])).toEqual([[0, 5]]);
    } finally {
        raw.close();
        original.close();
        rmSync(root, { recursive: true, force: true });
    }
});

test("table links index labels and escaped title pipes", () => {
    const root = mkdtempSync(join(tmpdir(), "notes-table-links-"));
    const path = join(root, "original", "notes.db");
    const original = NotesStore.open(path);
    const raw = new Database(path);
    try {
        raw.exec("PRAGMA foreign_keys = ON");
        while (indexNotesBatch(raw)) {}
        const target = original.create({ title: "Crow", text: "# Deck\n\nTreasure ^kept", author: "person" });
        const literal = original.create({ title: "Crow|Map", text: "Chart ^map", author: "person" });
        raw.query("INSERT INTO block_ids (doc, id, kind, target, rev) VALUES (?, 'old', 'alias', 'kept', 1)").run(target.id);
        raw.query("INSERT INTO block_ids (doc, id, kind, target, rev) VALUES (?, 'old-map', 'alias', 'map', 1)").run(literal.id);
        const rows = ["[[Crow|label]]", "[[Crow#Deck|deck]]", "[[Crow#^old|treasure]]", "[[Crow\\|Map]]", "[[Crow\\|Map#^old-map|chart label]]"];
        const text = ["| Link |", "| --- |", ...rows.map(row => `| ${encodeTablePipes(row)} |`)].join("\r\n");
        const source = original.create({ title: "Source", text, author: "person" });
        expect(raw.query("SELECT from_line, to_doc, to_id FROM refs WHERE from_doc = ? ORDER BY ordinal").all(source.id)).toEqual([
            { from_line: 2, to_doc: target.id, to_id: null },
            { from_line: 3, to_doc: target.id, to_id: null },
            { from_line: 4, to_doc: target.id, to_id: "old" },
            { from_line: 5, to_doc: literal.id, to_id: null },
            { from_line: 6, to_doc: literal.id, to_id: "old-map" },
        ]);
        expect(original.backlinks(target.id).backlinks.map(row => [row.paragraph, row.links])).toEqual([[2, 3]]);
        expect(original.backlinks(literal.id).backlinks.map(row => [row.paragraph, row.links])).toEqual([[5, 2]]);
        expect(original.read(source.id)?.text).toBe(text);
    } finally {
        raw.close();
        original.close();
        rmSync(root, { recursive: true, force: true });
    }
});

test("file-backed CRLF refs preserve tables and fenced regions", () => {
    const root = mkdtempSync(join(tmpdir(), "notes-table-regions-"));
    const path = join(root, "notes.db");
    const store = NotesStore.open(path);
    const raw = new Database(path);
    try {
        raw.exec("PRAGMA foreign_keys = ON");
        while (indexNotesBatch(raw)) {}
        const target = store.create({ title: "Crow", text: "# Crow", author: "person" });
        const literal = store.create({ title: "Crow|Map", text: "# Map", author: "person" });
        const text = [
            "# Source",
            "",
            "| First | Second |",
            "| --- | --- |",
            `| ${encodeTablePipes("[[Crow|label]]")} | ${encodeTablePipes("[[Crow\\|Map]]")} |`,
            "",
            "```text",
            "ignore [[Crow|label]]",
            "```",
            "",
            "Outside [[Crow|label]]",
        ].join("\r\n");
        const source = store.create({ title: "Source", text, author: "person" });
        expect(raw.query("SELECT from_line, to_doc, to_id FROM refs WHERE from_doc = ? ORDER BY ordinal").all(source.id)).toEqual([
            { from_line: 4, to_doc: target.id, to_id: null },
            { from_line: 4, to_doc: literal.id, to_id: null },
            { from_line: 10, to_doc: target.id, to_id: null },
        ]);
        expect(store.backlinks(target.id).backlinks.map(row => [row.paragraph, row.links])).toEqual([[4, 2]]);
        expect(store.backlinks(literal.id).backlinks.map(row => [row.paragraph, row.links])).toEqual([[4, 1]]);
    } finally {
        raw.close();
        store.close();
        rmSync(root, { recursive: true, force: true });
    }
});

test("completed old indexes gain link forms when the source is next saved", () => {
    const root = mkdtempSync(join(tmpdir(), "notes-link-lazy-"));
    const path = join(root, "notes.db");
    let store = NotesStore.open(path);
    const raw = new Database(path);
    try {
        raw.exec("PRAGMA foreign_keys = ON");
        while (indexNotesBatch(raw)) {}
        const target = store.create({ title: "Crow", text: "# Deck", author: "person" });
        const source = store.create({ title: "Source", text: "[[Crow|map]]\n[[Crow#Deck]]", author: "person" });
        raw.query("DELETE FROM ref_targets WHERE from_doc = ?").run(source.id);
        store.close();
        store = NotesStore.open(path);
        expect(store.backlinks(target.id).backlinks).toEqual([]);
        store.save({ id: source.id, baseRev: 1, text: source.text, author: "person" });
        expect(store.backlinks(target.id).backlinks.map(row => [row.paragraph, row.links])).toEqual([[0, 2]]);
    } finally {
        raw.close();
        store.close();
        rmSync(root, { recursive: true, force: true });
    }
});
