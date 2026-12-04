import { expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openNotes } from "../../../extensions/notes/runtime.ts";
import { singleTextChange, textFingerprint } from "../../../extensions/notes/save-change.ts";
import type { VeraExtensionRequestContext } from "../../../src/sdk/extensions.ts";

const context: VeraExtensionRequestContext = {
    signal: new AbortController().signal,
    origin: { kind: "extension-page", extensionId: "vera.notes", pageId: "notes" },
};

test("save wire validates changes and reports superseded", async () => {
    const root = mkdtempSync(join(tmpdir(), "notes-save-wire-"));
    const runtime = openNotes(root);
    try {
        const created = await runtime.handle("create", { title: "Note", text: "base", }, context) as { id: string };
        const common = { id: created.id, base_rev: 1 };
        const first = { ...common, text: "base first", editor: { id: "editor", seq: 1 } };
        await runtime.handle("save", first, context);
        const change = { ...common, change: { ...singleTextChange("base", "base first second") }, base: textFingerprint("base"), in_flight: { seq: 1, change: { ...singleTextChange("base", "base first") } }, editor: { id: "editor", seq: 2 } };
        await runtime.handle("save", change, context);
        expect(await runtime.handle("read", { id: created.id }, context)).toMatchObject({ text: "base first second" });
        expect(await runtime.handle("save", first, context)).toEqual({ notes_refusal: { status: 409, message: "superseded" } });
        expect(await runtime.handle("save", { ...change, editor: { id: "another", seq: 2 }, base: textFingerprint("wrong") }, context)).toEqual({ notes_refusal: { status: 409, message: "base text mismatch" } });
        expect(await runtime.handle("save", { ...common, text: "x", change: { ...singleTextChange("base", "x") } }, context)).toMatchObject({ notes_refusal: { status: 400 } });
        expect(await runtime.handle("save", { ...change, editor: { id: "another", seq: 2 }, change: { from: 0, to: 99, insert: "x" } }, context)).toMatchObject({ notes_refusal: { status: 400 } });
    } finally {
        runtime.dispose();
        rmSync(root, { recursive: true, force: true });
    }
});
