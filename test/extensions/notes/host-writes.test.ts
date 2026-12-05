import { expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { answerNotesRequest } from "../../../extensions/notes/process-server.ts";
import { callerOf, signCaller } from "../../../extensions/notes/process-wire.ts";
import { openNotes } from "../../../extensions/notes/runtime.ts";
import type { VeraExtensionRequestContext } from "../../../src/sdk/extensions.ts";
import { examples } from "../../fixtures/notes/examples.ts";

const signal = new AbortController().signal;
const host: VeraExtensionRequestContext = { signal, origin: { kind: "host" } };
const page: VeraExtensionRequestContext = {
    signal, origin: { kind: "extension-page", extensionId: "vera.notes", pageId: "notes" },
};
const editor: VeraExtensionRequestContext = { signal, origin: { kind: "host-extension" }, caller: "acme.editor" };

interface CreatedNote {
    readonly id: string;
}

interface SaveResult {
    readonly rev: number;
    readonly merged: boolean;
    readonly conflicts: readonly { readonly id: number; readonly author: string; readonly keptAuthor: string | null }[];
}

interface History {
    readonly revisions: readonly { readonly rev: number; readonly author: string }[];
}

test("@core host Notes writes preserve revisions and conflict behavior", async () => {
    const root = mkdtempSync(join(tmpdir(), "vera-notes-host-writes-"));
    let notes = openNotes(root);
    try {
        const created = await notes.handle("create", { title: "Crow chart", text: "first", author: "person" }, host) as unknown as CreatedNote;
        expect(created.id).toMatch(/^note_[0-7][0-9A-HJKMNP-TV-Z]{25}$/);
        expect(await notes.handle("read", { id: created.id }, host)).toEqual({ rev: 1, title: "Crow chart", text: "first" });
        const saved = await notes.handle("save", { id: created.id, base_rev: 1, text: "shore", author: "person" }, host) as unknown as SaveResult;
        expect(saved).toMatchObject({ rev: 2, merged: false, conflicts: [] });
        const late = await notes.handle("save", { id: created.id, base_rev: 1, text: "sail" }, host) as unknown as SaveResult;
        expect(late).toMatchObject({ rev: 2, merged: true, conflicts: [{ author: "host", keptAuthor: "host" }] });
        expect(await notes.handle("read", { id: created.id }, host)).toEqual({ rev: 2, title: "Crow chart", text: "shore" });

        const pageNote = await notes.handle("create", { title: "Page chart", text: "first" }, page) as unknown as CreatedNote;
        await notes.handle("save", { id: pageNote.id, base_rev: 1, text: "shore" }, page);
        const pageLate = await notes.handle("save", { id: pageNote.id, base_rev: 1, text: "sail" }, page) as unknown as SaveResult;
        expect(pageLate).toMatchObject({ rev: 2, merged: true, conflicts: [{ author: "person", keptAuthor: "person" }] });
        expect(() => notes.handle("save", { id: created.id, base_rev: 0, text: "bad" }, host))
            .toThrow("invalid base revision");
        expect(await notes.handle("save", { id: pageNote.id, base_rev: 0, text: "bad" }, page))
            .toEqual({ notes_refusal: { status: 409, message: "invalid base revision" } });
        for (const origin of [host, page]) {
            const mergeNote = await notes.handle("create", { title: "Merge chart", text: examples.F.base }, origin) as unknown as CreatedNote;
            await notes.handle("save", { id: mergeNote.id, base_rev: 1, text: examples.F.head }, origin);
            expect(await notes.handle("save", { id: mergeNote.id, base_rev: 1, text: examples.F.mine }, origin))
                .toMatchObject({ rev: 3, merged: true, conflicts: [] });
            expect(await notes.handle("read", { id: mergeNote.id }, origin)).toMatchObject({ rev: 3, text: examples.F.expected });
        }

        const editorNote = await notes.handle("create", { title: "Editor chart", text: "first" }, editor) as unknown as CreatedNote;
        await notes.handle("save", { id: editorNote.id, base_rev: 1, text: "second" }, editor);
        notes.dispose();
        notes = openNotes(root);
        expect(await notes.handle("read", { id: created.id }, host)).toEqual({ rev: 2, title: "Crow chart", text: "shore" });
        const history = await notes.handle("history", { id: created.id }, host) as unknown as History;
        expect(history.revisions.map((revision) => revision.author)).toEqual(["host", "host"]);
        const pageHistory = await notes.handle("history", { id: pageNote.id }, host) as unknown as History;
        expect(pageHistory.revisions.map((revision) => revision.author)).toEqual(["person", "person"]);
        const editorHistory = await notes.handle("history", { id: editorNote.id }, host) as unknown as History;
        expect(editorHistory.revisions.map((revision) => revision.author)).toEqual(["editor:acme.editor", "editor:acme.editor"]);
    } finally {
        notes.dispose();
        rmSync(root, { recursive: true, force: true });
    }
});

test("@core host Notes block, restore and resolution revisions use host attribution", async () => {
    const root = mkdtempSync(join(tmpdir(), "vera-notes-host-revisions-"));
    const notes = openNotes(root);
    try {
        const note = await notes.handle("create", { title: "Crow chart", text: "first\n\nsecond\n" }, host) as unknown as CreatedNote;
        const assigned = await notes.handle("block-id", { id: note.id, base_rev: 1, paragraph: 0 }, host) as { block_id: string; rev: number };
        expect(assigned.rev).toBe(2);
        await notes.handle("create", { title: "Reference", text: `[[Crow chart#^${assigned.block_id}]]` }, page);
        await notes.handle("save", { id: note.id, base_rev: 2, text: "second\n" }, page);
        expect(await notes.handle("restore-block", { id: note.id, block_id: assigned.block_id, base_rev: 3 }, host))
            .toMatchObject({ rev: 4 });
        expect(await notes.handle("restore", { id: note.id, rev: 1 }, host)).toEqual({ rev: 5 });
        const history = await notes.handle("history", { id: note.id }, host) as unknown as History;
        expect(history.revisions.map((revision) => revision.author)).toEqual(["host", "host", "person", "host", "host"]);

        const conflictNote = await notes.handle("create", { title: "Conflict", text: "first" }, host) as unknown as CreatedNote;
        await notes.handle("save", { id: conflictNote.id, base_rev: 1, text: "shore" }, page);
        const late = await notes.handle("save", { id: conflictNote.id, base_rev: 1, text: "sail" }, host) as unknown as SaveResult;
        expect(late.conflicts).toMatchObject([{ author: "host", keptAuthor: "person" }]);
        expect(await notes.handle("resolve", { conflict: late.conflicts[0]!.id, choice: "mine" }, host)).toEqual({ rev: 3 });
        const resolved = await notes.handle("history", { id: conflictNote.id }, host) as unknown as History;
        expect(resolved.revisions.map((revision) => revision.author)).toEqual(["host", "person", "host"]);

        expect(await notes.handle("rename", { id: conflictNote.id, title: "Renamed" }, host)).toEqual({});
        expect(await notes.handle("read", { id: conflictNote.id }, host)).toMatchObject({ rev: 3, title: "Renamed" });
        expect(await notes.handle("delete", { id: conflictNote.id }, host)).toEqual({ deleted: true });
    } finally {
        notes.dispose();
        rmSync(root, { recursive: true, force: true });
    }
});

test("@core Notes process preserves an absent origin for writes", async () => {
    const root = mkdtempSync(join(tmpdir(), "vera-notes-no-origin-"));
    const notes = openNotes(root);
    const secret = "local-test-secret";
    const token = signCaller(secret, callerOf(undefined));
    const post = (name: string, payload: object) => answerNotesRequest(new Request(`http://localhost/r/${name}`, {
        method: "POST", headers: { authorization: `Bearer ${token}` }, body: JSON.stringify(payload),
    }), secret, notes, () => {});
    try {
        const note = await notes.handle("create", { title: "Crow chart", text: "first" }, page) as unknown as CreatedNote;
        const read = await post("read", { id: note.id });
        expect(read.status).toBe(200);
        expect(await read.json()).toEqual({ value: { rev: 1, title: "Crow chart", text: "first" } });
        for (const [name, payload] of [
            ["create", { title: "Anonymous", text: "text" }],
            ["save", { id: note.id, base_rev: 1, text: "second" }],
            ["rename", { id: note.id, title: "Anonymous rename" }],
            ["delete", { id: note.id }],
            ["block-id", { id: note.id, base_rev: 1, paragraph: 0 }],
            ["restore-block", { id: note.id, block_id: "missing" }],
            ["restore", { id: note.id, rev: 1 }],
            ["resolve", { conflict: 1, choice: "mine" }],
        ] as const) {
            const response = await post(name, payload);
            expect(response.status).toBe(500);
            expect(await response.json()).toEqual({ error: "Notes save requires an identified origin" });
        }
        expect(await notes.handle("read", { id: note.id }, page)).toEqual({ rev: 1, title: "Crow chart", text: "first" });
    } finally {
        notes.dispose();
        rmSync(root, { recursive: true, force: true });
    }
});
