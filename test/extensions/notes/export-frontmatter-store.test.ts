import { expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { existsSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import sharp from "sharp";
import { LINK_INDEX_EXPORT_MESSAGE } from "../../../extensions/notes/block-frontmatter.ts";
import { ImageHost } from "../../../extensions/notes/image-host.ts";
import { ImageResults } from "../../../extensions/notes/image-results.ts";
import { MAX_NOTE_BYTES } from "../../../extensions/notes/limits.ts";
import { NotesStore } from "../../../extensions/notes/store.ts";
import type { NoteTextChange, SaveNoteResult } from "../../../extensions/notes/types.ts";
import { UPLOAD_OPEN_CONFLICTS_ERROR } from "../../../extensions/notes/upload-errors.ts";

interface Upload {
    note: { id: string };
    result?: SaveNoteResult;
    warnings?: string[];
}

async function upload(host: ImageHost, name: string, text: string, doc?: string, baseRev?: number): Promise<Upload> {
    const manifest = { name, sourcePath: name, textSize: Buffer.byteLength(text), images: [], ...(doc ? { doc, baseRev } : {}) };
    const { uploadId } = host.start({ manifest }) as { uploadId: string };
    return await host.upload({ uploadId, text }, "person") as Upload;
}

function snapshot(host: ImageHost, doc: string, frontmatter: boolean): string {
    const meta = host.meta({ doc, frontmatter }) as { token: string; rev: number; textSize: number };
    const chunks: Buffer[] = [];
    let offset: number | null = 0;
    while (offset !== null && offset < meta.textSize) {
        const chunk = host.chunk({ doc, rev: meta.rev, token: meta.token, offset }) as { data: string; next: number | null };
        chunks.push(Buffer.from(chunk.data, "base64"));
        offset = chunk.next;
    }
    host.closeExport({ token: meta.token });
    return Buffer.concat(chunks).toString("utf8");
}

function apply(text: string, changes: readonly NoteTextChange[] | null): string {
    for (const change of [...(changes ?? [])].reverse()) text = text.slice(0, change.from) + change.insert + text.slice(change.to);
    return text;
}

test("file-backed export and upload preserve bytes and mark imported deletions non-restorable", async () => {
    const root = mkdtempSync(join(tmpdir(), "notes-block-export-"));
    const original = NotesStore.open(join(root, "original", "notes.db"));
    const originalHost = new ImageHost(original, join(root, "original"));
    const imported = NotesStore.open(join(root, "imported", "notes.db"));
    const importedHost = new ImageHost(imported, join(root, "imported"));
    const raw = new Database(join(root, "imported", "notes.db"), { readonly: true });
    try {
        const targetText = "\uFEFF---\r\ncustom:  yes # retain\r\n---\r\nLaunch\r\n\r\nGone ^gone\r\n";
        const target = original.create({ title: "C# notes", text: targetText, author: "person" });
        const linkTitle = "C\\# notes";
        const sourceText = `\uFEFF---\r\ncustom: "[[${linkTitle}#^mine]]"\r\n---\r\n[[${linkTitle}#^mine]] ![[${linkTitle}#^mine]]\r\n\`[[${linkTitle}#^mine]]\` [[1]](http://x)\r\n\\[[${linkTitle}#^mine]] [[${linkTitle}#^gone]]\r\n`;
        const source = original.create({ title: "Source", text: sourceText, author: "person" });
        original.save({ id: target.id, baseRev: 1, text: targetText.replace("Launch\r\n", "Launch ^head\r\n"), author: "person" });
        original.save({ id: target.id, baseRev: 1, text: targetText.replace("Launch\r\n", "Launch ^mine\r\n"), author: "person" });
        const current = original.read(target.id)!;
        expect(original.resolveLink("C# notes", "mine")).toMatchObject({ status: "resolved", blockId: "head" });
        original.save({ id: target.id, baseRev: current.headRev, text: current.text.replace("\r\nGone ^gone\r\n", "\r\n"), author: "person" });
        const saved = original.read(target.id)!;
        const deleted = original.resolveLink("C# notes", "gone");
        expect(deleted).toMatchObject({ status: "deleted", rev: saved.headRev });
        const sourceExport = snapshot(originalHost, source.id, true);
        expect(sourceExport).toBe(sourceText.replace(
            `[[${linkTitle}#^mine]] ![[${linkTitle}#^mine]]`,
            `[[${linkTitle}#^head]] ![[${linkTitle}#^head]]`,
        ));
        expect(snapshot(originalHost, source.id, false)).toBe(sourceText);
        const targetExport = snapshot(originalHost, target.id, true);
        expect(targetExport).toBe(saved.text.replace("---\r\nLaunch", `vera-block-aliases: ["mine = head"]\r\nvera-deleted-blocks: ["gone rev ${saved.headRev}"]\r\n---\r\nLaunch`));
        expect(snapshot(originalHost, target.id, false)).toBe(saved.text);

        imported.create({ title: "Source", text: `[[${linkTitle}#^mine]] [[${linkTitle}#^gone]]`, author: "person" });
        const uploaded = await upload(importedHost, "C# notes.md", targetExport);
        expect(uploaded.warnings).toBeUndefined();
        const id = uploaded.note.id;
        expect(imported.read(id)?.text).toBe(saved.text);
        expect(raw.query("SELECT id, kind, target, rev FROM block_ids WHERE doc = ? ORDER BY id").all(id)).toEqual([
            { id: "gone", kind: "deleted", target: null, rev: null },
            { id: "mine", kind: "alias", target: "head", rev: null },
        ]);
        expect(imported.resolveLink("C# notes", "gone")).toMatchObject({ status: "deleted", rev: null });
        expect(imported.resolveLink("C# notes", "mine")).toMatchObject({ status: "resolved", blockId: "head" });
        expect(() => imported.restoreBlock({ id, blockId: "gone", author: "person" })).toThrow("deleted block not found");
        const roundtrip = snapshot(importedHost, id, true);
        expect(roundtrip).toBe(targetExport.replace(`gone rev ${saved.headRev}`, "gone"));
        const again = await upload(importedHost, "C# notes.md", roundtrip, id, imported.head(id));
        expect(apply(roundtrip, again.result!.patch)).toBe(imported.read(id)!.text);
        expect(snapshot(importedHost, id, true)).toBe(roundtrip);
        expect(() => imported.restoreBlock({ id, blockId: "gone", author: "person" })).toThrow("deleted block not found");

        const sourceNote = imported.list().notes.find(note => note.title === "Source")!;
        imported.save({ id: sourceNote.id, baseRev: sourceNote.headRev, text: "No references", author: "person" });
        expect(raw.query("SELECT id FROM block_ids WHERE doc = ?").all(id)).toEqual([]);
        expect(snapshot(importedHost, id, true)).toBe(imported.read(id)!.text);
    } finally {
        raw.close();
        originalHost.dispose();
        importedHost.dispose();
        original.close();
        imported.close();
        rmSync(root, { recursive: true, force: true });
    }
});

test("an imported deletion cannot restore an unrelated local revision with the same number", async () => {
    const root = mkdtempSync(join(tmpdir(), "notes-block-foreign-rev-"));
    const store = NotesStore.open(join(root, "notes.db"));
    const host = new ImageHost(store, root);
    const raw = new Database(join(root, "notes.db"), { readonly: true });
    try {
        store.create({ title: "Source", text: "[[Target#^gone]]", author: "person" });
        const text = '---\nvera-deleted-blocks: ["gone rev 12"]\n---\nBody\n';
        const { note } = await upload(host, "Target.md", text);
        for (let revision = 2; revision <= 12; revision++) {
            store.save({ id: note.id, baseRev: revision - 1, text: `Body\n\nChange ${revision}`, author: "person" });
        }
        expect(raw.query("SELECT rev FROM revisions WHERE doc = ? AND rev = 12").get(note.id)).toEqual({ rev: 12 });
        expect(store.resolveLink("Target", "gone")).toMatchObject({ status: "deleted", rev: null });
        expect(() => store.restoreBlock({ id: note.id, blockId: "gone", author: "person" })).toThrow("deleted block not found");
        expect(snapshot(host, note.id, true)).toContain('vera-deleted-blocks: ["gone"]');
    } finally {
        raw.close();
        host.dispose();
        store.close();
        rmSync(root, { recursive: true, force: true });
    }
});

test("export follows alias chains and keeps referenced deleted endpoints", () => {
    const root = mkdtempSync(join(tmpdir(), "notes-block-chains-"));
    const store = NotesStore.open(join(root, "notes.db"));
    const host = new ImageHost(store, root);
    const raw = new Database(join(root, "notes.db"));
    try {
        const target = store.create({ title: "Target", text: "Body ^live\n", author: "person" });
        const text = "[[Target#^old]] [[Target#^ghost]] [[Target#^live]] [[Target#^missing]]";
        const source = store.create({ title: "Source", text, author: "person" });
        const insert = raw.query("INSERT INTO block_ids (doc, id, kind, target, rev) VALUES (?, ?, ?, ?, ?)");
        insert.run(target.id, "old", "alias", "middle", 1);
        insert.run(target.id, "middle", "alias", "live", 1);
        insert.run(target.id, "ghost", "alias", "gone", 1);
        insert.run(target.id, "gone", "deleted", null, 3);
        store.create({ title: "Target", text: "Different ^other", author: "person" });
        const rewritten = text.replace("#^old", "#^live");
        expect(snapshot(host, source.id, true)).toBe(rewritten);
        const exported = snapshot(host, target.id, true);
        expect(exported).toContain('vera-block-aliases: ["ghost = gone","middle = live","old = middle"]');
        expect(exported).toContain('vera-deleted-blocks: ["gone rev 3"]');
        raw.exec("UPDATE note_index_state SET phase = 'titles', failed = 0");
        expect(snapshot(host, source.id, true)).toBe(rewritten);
        expect(() => host.meta({ doc: target.id, frontmatter: true })).toThrow(LINK_INDEX_EXPORT_MESSAGE);
    } finally {
        raw.close();
        host.dispose();
        store.close();
        rmSync(root, { recursive: true, force: true });
    }
});

test("malformed and conflicting keys stay in uploaded text with warnings", async () => {
    const root = mkdtempSync(join(tmpdir(), "notes-block-warning-"));
    const store = NotesStore.open(join(root, "notes.db"));
    const host = new ImageHost(store, root);
    try {
        const source = "\uFEFF---\r\nother:  x\r\nvera-block-aliases: invalid # retain\r\n---\r\nBody\r\n";
        const first = await upload(host, "Notes.md", source);
        expect(first.warnings?.join()).toContain("vera-block-aliases");
        expect(store.read(first.note.id)?.text).toBe(source);
        expect(snapshot(host, first.note.id, true)).toBe(source);
        const conflicting = "---\nvera-deleted-blocks: [\"live rev 12\"]\n---\nBody ^live\n";
        const second = await upload(host, "Notes.md", conflicting, first.note.id, 1);
        expect(second.warnings?.join()).toContain("vera-deleted-blocks");
        expect(store.read(first.note.id)?.text).toBe(conflicting);
        expect(apply(conflicting, second.result!.patch)).toBe(conflicting);
    } finally {
        host.dispose();
        store.close();
        rmSync(root, { recursive: true, force: true });
    }
});

test("an unchanged upload prunes imported IDs with no references", async () => {
    const root = mkdtempSync(join(tmpdir(), "notes-block-prune-"));
    const store = NotesStore.open(join(root, "notes.db"));
    const host = new ImageHost(store, root);
    const raw = new Database(join(root, "notes.db"), { readonly: true });
    try {
        const stored = "---\n---\nBody ^kept\n";
        const note = store.create({ title: "Target", text: stored, author: "person" });
        const text = '---\nvera-block-aliases: ["old = kept"]\nvera-deleted-blocks: ["gone rev 12"]\n---\nBody ^kept\n';
        const result = await upload(host, "Target.md", text, note.id, 1);
        expect(result.warnings).toBeUndefined();
        expect(store.read(note.id)?.text).toBe(stored);
        expect(raw.query("SELECT id FROM block_ids WHERE doc = ?").all(note.id)).toEqual([]);
    } finally {
        raw.close();
        host.dispose();
        store.close();
        rmSync(root, { recursive: true, force: true });
    }
});

test("a failed upload rolls back metadata and note changes together", async () => {
    const root = mkdtempSync(join(tmpdir(), "notes-block-rollback-"));
    const store = NotesStore.open(join(root, "notes.db"));
    const results = new ImageResults(root);
    results.pack = () => { throw new Error("result packing failed"); };
    const host = new ImageHost(store, root, results);
    const raw = new Database(join(root, "notes.db"), { readonly: true });
    try {
        const stored = "---\n---\nBody ^kept\n";
        const note = store.create({ title: "Target", text: stored, author: "person" });
        store.create({ title: "Source", text: "[[Target#^old]] [[Target#^gone]]", author: "person" });
        const text = '---\nvera-block-aliases: ["old = kept"]\nvera-deleted-blocks: ["gone rev 12"]\n---\nChanged ^kept\n';
        await expect(upload(host, "Target.md", text, note.id, 1)).rejects.toThrow("result packing failed");
        expect(store.read(note.id)).toMatchObject({ text: stored, headRev: 1 });
        expect(raw.query("SELECT id FROM block_ids WHERE doc = ?").all(note.id)).toEqual([]);
        expect(store.resolveLink("Target", "old").status).toBe("unresolved");
    } finally {
        raw.close();
        host.dispose();
        store.close();
        rmSync(root, { recursive: true, force: true });
    }
});

test("open conflicts refuse staged frontmatter before import or writes", async () => {
    const root = mkdtempSync(join(tmpdir(), "notes-block-conflict-"));
    const store = NotesStore.open(join(root, "notes.db"));
    const host = new ImageHost(store, root);
    const raw = new Database(join(root, "notes.db"), { readonly: true });
    try {
        const base = "Start\nLaunch Friday\nEnd ^kept\n";
        const note = store.create({ title: "Target", text: base, author: "person" });
        store.create({ title: "Source", text: "[[Target#^old]] [[Target#^gone]]", author: "person" });
        const head = base.replace("Friday", "Monday");
        store.save({ id: note.id, baseRev: 1, text: head, author: "person" });
        const text = '---\nvera-block-aliases: ["old = kept"]\nvera-deleted-blocks: ["gone rev 12"]\n---\nChanged ^kept\n\n![map](map.png)\n';
        const image = await sharp({ create: { width: 1, height: 1, channels: 3, background: "red" } }).png().toBuffer();
        const manifest = {
            name: "Target.md", sourcePath: "Target.md", textSize: Buffer.byteLength(text), doc: note.id, baseRev: 2,
            images: [{ path: "map.png", name: "map.png", size: image.length }],
        };
        const staged = host.start({ manifest }) as { uploadId: string };
        await host.image({ uploadId: staged.uploadId, path: "map.png", data: image.toString("base64") });
        const conflict = store.save({ id: note.id, baseRev: 1, text: base.replace("Friday", "Tuesday"), author: "person" });
        expect(conflict.rev).toBe(2);
        expect(conflict.conflicts).toHaveLength(1);

        const state = () => ({
            note: store.read(note.id),
            source: store.sourcePath(note.id),
            revisions: raw.query("SELECT * FROM revisions ORDER BY doc, rev").all(),
            conflicts: raw.query("SELECT * FROM conflicts ORDER BY id").all(),
            ids: raw.query("SELECT * FROM block_ids ORDER BY doc, id").all(),
            refs: raw.query("SELECT * FROM refs ORDER BY from_doc, from_line, ordinal").all(),
            items: raw.query("SELECT * FROM image_items ORDER BY id").all(),
            links: raw.query("SELECT * FROM links ORDER BY doc, path").all(),
            files: existsSync(join(root, "images")) ? readdirSync(join(root, "images")).sort() : [],
        });
        const before = state();
        let prepared = 0;
        const prepare = store.prepareBlockImport.bind(store);
        store.prepareBlockImport = (id, incoming) => {
            prepared++;
            return prepare(id, incoming);
        };
        const metadata = { aliases: [{ id: "old", target: "kept" }], deleted: [{ id: "gone", rev: 12 }] };
        expect(() => store.saveWithImages({ id: note.id, baseRev: 2, text, author: "person" }, [], "Target.md", [], metadata))
            .toThrow(UPLOAD_OPEN_CONFLICTS_ERROR);
        expect(state()).toEqual(before);
        await expect(host.upload({ uploadId: staged.uploadId, text }, "person")).rejects.toThrow(UPLOAD_OPEN_CONFLICTS_ERROR);
        expect(prepared).toBe(0);
        expect(state()).toEqual(before);
        expect(readdirSync(join(root, "image-staging"))).toEqual([]);

        store.resolve({ conflict: conflict.conflicts[0]!.id, choice: "theirs", author: "person" });
        const retry = host.start({ manifest }) as { uploadId: string };
        await host.image({ uploadId: retry.uploadId, path: "map.png", data: image.toString("base64") });
        const result = await host.upload({ uploadId: retry.uploadId, text }, "person") as Upload;
        expect(prepared).toBe(1);
        expect(result.warnings).toBeUndefined();
        expect(result.result?.conflicts).toEqual([]);
        expect(apply(text, result.result!.patch)).toBe(store.read(note.id)!.text);
        expect(raw.query("SELECT id, kind, target, rev FROM block_ids WHERE doc = ? ORDER BY id").all(note.id)).toEqual([
            { id: "gone", kind: "deleted", target: null, rev: null },
            { id: "old", kind: "alias", target: "kept", rev: null },
        ]);
        expect(host.lookup({ doc: note.id, path: "map.png" })).toMatchObject({ mime: "image/png", size: image.length });
        expect(readdirSync(join(root, "image-staging"))).toEqual([]);
    } finally {
        raw.close();
        host.dispose();
        store.close();
        rmSync(root, { recursive: true, force: true });
    }
});

test("only notes with deleted IDs wait for link indexing", () => {
    const root = mkdtempSync(join(tmpdir(), "notes-block-index-"));
    const store = NotesStore.open(join(root, "notes.db"));
    const host = new ImageHost(store, root);
    const raw = new Database(join(root, "notes.db"));
    try {
        const target = store.create({ title: "Target", text: "Present", author: "person" });
        const source = store.create({ title: "Source", text: "[[Target#^gone]]", author: "person" });
        raw.query("INSERT INTO block_ids (doc, id, kind, target, rev) VALUES (?, 'gone', 'deleted', NULL, 2)").run(target.id);
        raw.exec("UPDATE note_index_state SET phase = 'refs', failed = 0");
        expect(snapshot(host, target.id, false)).toBe("Present");
        expect(snapshot(host, source.id, true)).toBe("[[Target#^gone]]");
        expect(() => host.meta({ doc: target.id, frontmatter: true })).toThrow(LINK_INDEX_EXPORT_MESSAGE);
        raw.exec("UPDATE note_index_state SET phase = 'done'");
        expect(snapshot(host, target.id, true)).toContain('vera-deleted-blocks: ["gone rev 2"]');
    } finally {
        raw.close();
        host.dispose();
        store.close();
        rmSync(root, { recursive: true, force: true });
    }
});

test("alias rewriting stops before oversized output can be assembled", () => {
    const root = mkdtempSync(join(tmpdir(), "notes-block-rewrite-limit-"));
    const store = NotesStore.open(join(root, "notes.db"));
    const host = new ImageHost(store, root);
    const raw = new Database(join(root, "notes.db"));
    try {
        const kept = "k".repeat(100_000);
        const target = store.create({ title: "Target", text: `Body ^${kept}`, author: "person" });
        raw.query("INSERT INTO block_ids (doc, id, kind, target, rev) VALUES (?, 'old', 'alias', ?, 1)").run(target.id, kept);
        const source = store.create({ title: "Source", text: "[[Target#^old]] ".repeat(20), author: "person" });
        expect(() => snapshot(host, source.id, true)).toThrow("invalid note text size");
        expect(snapshot(host, source.id, false)).toBe("[[Target#^old]] ".repeat(20));
    } finally {
        raw.close();
        host.dispose();
        store.close();
        rmSync(root, { recursive: true, force: true });
    }
});

test("frontmatter counts toward the existing export size limit", () => {
    const root = mkdtempSync(join(tmpdir(), "notes-block-limit-"));
    const store = NotesStore.open(join(root, "notes.db"));
    const host = new ImageHost(store, root);
    const raw = new Database(join(root, "notes.db"));
    try {
        const note = store.create({ title: "Capacity", text: "x".repeat(MAX_NOTE_BYTES), author: "person" });
        store.create({ title: "Source", text: "[[Capacity#^gone]]", author: "person" });
        raw.query("INSERT INTO block_ids (doc, id, kind, target, rev) VALUES (?, 'gone', 'deleted', NULL, 2)").run(note.id);
        expect(snapshot(host, note.id, false).length).toBe(MAX_NOTE_BYTES);
        expect(() => host.meta({ doc: note.id, frontmatter: true })).toThrow("invalid note text size");
    } finally {
        raw.close();
        host.dispose();
        store.close();
        rmSync(root, { recursive: true, force: true });
    }
});
