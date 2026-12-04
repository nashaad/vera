import { expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { NotesApi } from "../../../extensions/notes/browser/api.ts";
import { EditorBuffer } from "../../../extensions/notes/browser/editor-buffer.ts";
import { SaveLoop } from "../../../extensions/notes/browser/save-loop.ts";
import { NotesStore, SupersededSaveError } from "../../../extensions/notes/store.ts";
import { singleTextChange } from "../../../extensions/notes/save-change.ts";
import type { NoteSaveEditor, NoteTextChange } from "../../../extensions/notes/types.ts";
import { installDOM } from "../../../packages/notes/test/dom.ts";

interface SaveBody {
    id: string;
    base_rev: number;
    text?: string;
    base?: { length: number; hash: string };
    change?: NoteTextChange;
    in_flight?: { seq: number; change: NoteTextChange };
    editor: NoteSaveEditor;
}

interface RecordedRequest {
    body: SaveBody;
    keepalive: boolean;
    result: string;
}

test("@core duplicate keepalive retry preserves later and remote edits without a stale conflict", async () => {
    const restoreDOM = installDOM();
    const root = mkdtempSync(join(tmpdir(), "notes-duplicate-retry-"));
    const store = NotesStore.open(join(root, "notes.db"));
    const originalFetch = globalThis.fetch;
    const originalWarn = console.warn;
    const note = store.create({ title: "Note", text: "crow sails toward island", author: "person" });
    const api = new NotesApi("/notes/");
    const requests: RecordedRequest[] = [];
    const conflictDrafts: string[] = [];
    let loop!: SaveLoop;
    const buffer = new EditorBuffer(document.body, note.text, () => loop.changed(), undefined, [], { source: true });
    const replace = (text: string) => buffer.view.dispatch({ changes: { from: 0, to: buffer.view.state.doc.length, insert: text } });
    try {
        console.warn = () => {};
        globalThis.fetch = (async (_url, init) => {
            const body = JSON.parse(String(init!.body)) as SaveBody;
            const record = { body, keepalive: init!.keepalive === true, result: "" };
            requests.push(record);
            try {
                const result = store.save({
                    id: body.id, baseRev: body.base_rev,
                    ...(body.change === undefined
                        ? { text: body.text! }
                        : { base: body.base!, change: body.change, inFlight: body.in_flight }),
                    editor: body.editor, author: "person",
                });
                record.result = "saved";
                conflictDrafts.push(...store.conflicts(note.id, { state: "open" }).conflicts.map(conflict => conflict.mine));
                if (requests.length === 1) {
                    replace("crow sails toward lagoon safely");
                    const head = store.read(note.id)!;
                    store.save({ id: note.id, baseRev: head.headRev, text: "crow sails toward harbor safely", author: "other" });
                    throw new TypeError("reply lost");
                }
                return Response.json(result);
            } catch (error) {
                if (error instanceof SupersededSaveError) {
                    record.result = error.code;
                    return Response.json({ error: error.code }, { status: 409 });
                }
                throw error;
            }
        }) as typeof fetch;
        loop = new SaveLoop({
            rev: note.headRev, text: note.text, buffer,
            setTimer: () => 0 as unknown as ReturnType<typeof setTimeout>, clearTimer: () => {},
            save: (rev, text, updates, editor, signal) => api.save(note.id, rev, text, updates, editor, signal),
            saveLeaving: (rev, leaving, updates, editor, signal) => api.saveLeaving(note.id, rev, leaving, updates, editor, signal),
            onStatus: () => {}, onConflicts: () => {},
        });
        replace("crow sails toward island safely");
        expect(await loop.saveForPoll()).toBe(false);
        expect(requests.slice(0, 2).map(request => [request.keepalive, request.result])).toEqual([[true, "saved"], [false, "superseded"]]);
        expect(requests[1]!.body).toEqual(requests[0]!.body);
        expect(await loop.saveNow()).toBe(true);
        expect(requests[2]!.body.change).toEqual(singleTextChange(note.text, "crow sails toward island safely"));
        const saved = store.read(note.id)!.text;
        const conflicts = store.conflicts(note.id, { state: "open" }).conflicts;
        const durable = [saved, ...conflicts.flatMap(conflict => [conflict.mine, conflict.kept])].join("\n");
        expect(durable).toContain("lagoon");
        expect(durable).toContain("harbor");
        expect(conflictDrafts).not.toContain("crow sails toward island safely");
        expect(conflicts.map(conflict => conflict.mine)).not.toContain("crow sails toward island safely");
        expect(requests.slice(2).some(request => JSON.stringify(request.body.in_flight) === JSON.stringify({
            seq: requests[0]!.body.editor.seq,
            change: singleTextChange(note.text, "crow sails toward island safely"),
        }))).toBe(true);
    } finally {
        loop?.stop();
        buffer.destroy();
        globalThis.fetch = originalFetch;
        console.warn = originalWarn;
        store.close();
        rmSync(root, { recursive: true, force: true });
        restoreDOM();
    }
});
