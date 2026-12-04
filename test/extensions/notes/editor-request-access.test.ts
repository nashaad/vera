import { expect, test } from "bun:test";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { NoteLiveChanges, NoteTextChange, SaveNoteResult } from "../../../extensions/notes/types.ts";
import { includedExtensions } from "../../../src/extensions/included.ts";
import { startExtensionRegistry } from "../../../src/extensions/registry.ts";
import { examples } from "../../fixtures/notes/examples.ts";

function applyPatch(text: string, patch: readonly NoteTextChange[] | null): string {
    if (patch === null) return text;
    let result = "";
    let position = 0;
    for (const change of patch) {
        result += text.slice(position, change.from) + change.insert;
        position = change.to;
    }
    return result + text.slice(position);
}

test("@core Notes editor read, save, head and changes requests enforce permissions", async () => {
    const root = mkdtempSync(join(tmpdir(), "vera-notes-editor-requests-"));
    const extension = (id: string, capabilities: string[]) => {
        const path = join(root, id);
        mkdirSync(path);
        writeFileSync(join(path, "vera.extension.json"), JSON.stringify({
            id, version: "1", sdk: "1", entrypoint: "extension.ts", capabilities,
        }));
        writeFileSync(join(path, "extension.ts"), `
            export function activate(vera) {
                vera.requests.handle("relay", ({ name, payload }) => vera.requests.call("vera.notes", name, payload));
            }
        `);
        return { path, enabled: true, config: {} };
    };
    const editor = extension("acme.editor", ["requests.handle", "requests.call"]);
    const noCapability = extension("acme.no-call", ["requests.handle"]);
    const notes = includedExtensions().find((entry) => entry.id === "vera.notes")!;
    const registry = await startExtensionRegistry({
        extensions: [{ path: notes.path, enabled: true, config: {} }, editor, noCapability],
        storageRoots: { profile: root, machine: join(root, "machine") },
        requestCallsAvailable: true,
    });
    const signal = AbortSignal.timeout(10_000);
    const direct = (name: string, payload: unknown) => registry.handlePageRequest("vera.notes", "notes", name, payload as never, signal);
    const relay = (id: string, name: string, payload: unknown) => registry.handleRequest(id, "relay", { name, payload } as never, signal);
    try {
        const fixture = examples.F;
        const created = await direct("create", { title: "Merge", text: fixture.base }) as { id: string };
        expect(await relay("acme.editor", "read", { id: created.id }))
            .toEqual({ title: "Merge", rev: 1, text: fixture.base });
        expect(await relay("acme.editor", "head", { id: created.id })).toEqual({ rev: 1, title: "Merge", image_version: 0, conflict_version: "0" });
        expect(await relay("acme.editor", "changes", { id: created.id, from: 1 })).toEqual({
            rev: 1, patch: [], revisions: [], marks: [],
        });
        await direct("save", { id: created.id, base_rev: 1, text: fixture.head });
        const merged = await relay("acme.editor", "save", {
            id: created.id, base_rev: 1, text: fixture.mine,
        }) as unknown as SaveNoteResult;
        expect(merged).toMatchObject({ rev: 3, merged: true, conflicts: [] });
        expect(applyPatch(fixture.mine, merged.patch)).toBe(fixture.expected);
        expect(await relay("acme.editor", "read", { id: created.id }))
            .toEqual({ title: "Merge", rev: 3, text: fixture.expected });
        expect(await relay("acme.editor", "head", { id: created.id })).toEqual({ rev: 3, title: "Merge", image_version: 0, conflict_version: "0" });
        const changes = await relay("acme.editor", "changes", { id: created.id, from: 1 }) as unknown as NoteLiveChanges;
        expect(changes.rev).toBe(3);
        expect(changes.revisions).toEqual([{ rev: 3, author: "editor:acme.editor" }, { rev: 2, author: "person" }]);
        expect(changes.marks.some((mark) => mark.author === "editor:acme.editor" && mark.rev === 3)).toBe(true);
        expect("patch" in changes).toBe(true);
        if ("patch" in changes) expect(applyPatch(fixture.base, changes.patch)).toBe(fixture.expected);
        const short = await direct("create", { title: "Short", text: "a" }) as { id: string };
        await relay("acme.editor", "save", { id: short.id, base_rev: 1, text: "b" });
        expect(await relay("acme.editor", "changes", { id: short.id, from: 1 })).toEqual({
            rev: 2, text: "b", revisions: [{ rev: 2, author: "editor:acme.editor" }],
            marks: [{ start: 0, end: 1, author: "editor:acme.editor", rev: 2 }],
        });
        await expect(relay("acme.editor", "head", { id: "missing" })).rejects.toThrow("note not found");
        await expect(relay("acme.editor", "changes", { id: "missing", from: 1 })).rejects.toThrow("note not found");
        await expect(relay("acme.editor", "changes", { id: created.id, from: 0 })).rejects.toThrow();

        const conflictFixture = examples.H;
        const conflictNote = await direct("create", { title: "Conflict", text: conflictFixture.base }) as { id: string };
        await direct("save", { id: conflictNote.id, base_rev: 1, text: conflictFixture.head });
        const conflict = await relay("acme.editor", "save", {
            id: conflictNote.id, base_rev: 1, text: conflictFixture.mine,
        }) as unknown as SaveNoteResult;
        expect(conflict).toMatchObject({ rev: 2, merged: true, conflicts: [{
            ...conflictFixture.conflict, doc: conflictNote.id, author: "editor:acme.editor", state: "open",
        }] });
        expect(applyPatch(conflictFixture.mine, conflict.patch)).toBe(conflictFixture.expected);
        await expect(relay("acme.no-call", "read", { id: created.id })).rejects.toThrow("did not declare requests.call");
        await expect(relay("acme.editor", "rename", { id: created.id, title: "Denied" }))
            .rejects.toMatchObject({ code: "request_not_open" });
        await expect(relay("acme.editor", "block-id", { id: created.id }))
            .rejects.toMatchObject({ code: "request_not_open" });
    } finally {
        await registry.close();
        rmSync(root, { recursive: true, force: true });
    }
});
