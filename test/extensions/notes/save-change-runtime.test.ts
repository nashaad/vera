import { expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openNotes } from "../../../extensions/notes/runtime.ts";
import type { VeraExtensionRequestContext } from "../../../src/sdk/extensions.ts";

const context: VeraExtensionRequestContext = {
    signal: new AbortController().signal,
    origin: { kind: "extension-page", extensionId: "vera.notes", pageId: "notes" },
};

test("save wire merges full text and validates revisions and text", async () => {
    const root = mkdtempSync(join(tmpdir(), "notes-save-wire-"));
    const runtime = openNotes(root);
    try {
        const created = await runtime.handle("create", { title: "Note", text: "one\n\ntwo\n" }, context) as { id: string };
        const common = { id: created.id, base_rev: 1 };
        await runtime.handle("save", { ...common, text: "ONE\n\ntwo\n" }, context);
        expect(await runtime.handle("save", { ...common, text: "one\n\ntwo changed\n" }, context)).toMatchObject({ merged: true, conflicts: [] });
        expect(await runtime.handle("read", { id: created.id }, context)).toMatchObject({ text: "ONE\n\ntwo changed\n" });
        expect(await runtime.handle("save", { id: created.id, base_rev: 99, text: "x" }, context)).toMatchObject({ notes_refusal: { status: 409 } });
        expect(await runtime.handle("save", { ...common }, context)).toMatchObject({ notes_refusal: { status: 400 } });
    } finally {
        runtime.dispose();
        rmSync(root, { recursive: true, force: true });
    }
});
