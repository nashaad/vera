import { expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ImageHost } from "../../../extensions/notes/image-host.ts";
import { NotesStore } from "../../../extensions/notes/store.ts";

test("full-text reads preserve bytes and normal saves advance the revision", () => {
    const root = mkdtempSync(join(tmpdir(), "notes-full-read-"));
    const store = NotesStore.open(join(root, "notes.db"));
    const host = new ImageHost(store, root);
    try {
        const text = `\uFEFF---\r\ncustom:  yes # retain\r\n---\r\n${"x".repeat(65520)}🦜\r\n`;
        const note = store.create({ title: "Chart", text, author: "person" });
        const meta = host.meta({ doc: note.id }) as { token: string; rev: number; textSize: number };
        const chunks: Buffer[] = [];
        let offset: number | null = 0;
        while (offset !== null && offset < meta.textSize) {
            const chunk = host.chunk({ doc: note.id, rev: meta.rev, token: meta.token, offset }) as { data: string; next: number | null };
            chunks.push(Buffer.from(chunk.data, "base64"));
            offset = chunk.next;
        }
        expect(chunks.length).toBeGreaterThan(1);
        expect(Buffer.concat(chunks).toString("utf8")).toBe(text);
        expect(host.closeExport({ token: meta.token })).toEqual({ ok: true });

        const updated = `${text}Treasure\r\n`;
        expect(store.save({ id: note.id, baseRev: meta.rev, text: updated, author: "person" }).rev).toBe(2);
        expect(store.read(note.id)).toMatchObject({ headRev: 2, text: updated });
        expect(store.revision(note.id, 1)).toBe(text);
    } finally {
        host.dispose();
        store.close();
        rmSync(root, { recursive: true, force: true });
    }
});
