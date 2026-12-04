import { expect, test } from "bun:test";
import { forceParsing } from "@codemirror/language";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { installDOM } from "../../../packages/notes/test/dom.ts";
import { EditorBuffer } from "../../../extensions/notes/browser/editor-buffer.ts";
import { SaveLoop } from "../../../extensions/notes/browser/save-loop.ts";
import { NotesStore } from "../../../extensions/notes/store.ts";

test("@core highlighted edits save exact bytes to the Notes store", async () => {
    const restore = installDOM();
    const root = mkdtempSync(join(tmpdir(), "vera-notes-code-"));
    const path = join(root, "notes.db");
    const store = NotesStore.open(path);
    const parent = document.createElement("div");
    document.body.append(parent);
    let buffer: EditorBuffer | undefined;
    let loop: SaveLoop | undefined;
    let storeClosed = false;
    try {
        const initial = "# Crow\n\n```ts\n\n```\n";
        const note = store.create({ title: "Chart", text: initial, author: "person" });
        buffer = new EditorBuffer(parent, initial, () => loop?.changed());
        loop = new SaveLoop({
            rev: note.headRev,
            text: initial,
            buffer,
            save: async (baseRev, text) => store.save({ id: note.id, baseRev, text, author: "person" }),
            onStatus: () => {},
            onConflicts: () => {},
        });
        const insert = "\tconst crow = 'café 🐦';";
        const position = initial.indexOf("\n\n```", initial.indexOf("```ts")) + 1;
        buffer.view.dispatch({ changes: { from: position, insert } });
        const expected = initial.slice(0, position) + insert + initial.slice(position);
        const tokens = (): Array<string | null> => [...parent.querySelectorAll(".cm-md-code-block span")].map(span => span.textContent);
        // Fence languages load by dynamic import, so highlighting lands a few ticks later.
        for (let tries = 0; tries < 100 && !tokens().includes("const"); tries++) {
            await new Promise(resolve => setTimeout(resolve, 20));
            forceParsing(buffer.view, buffer.view.state.doc.length, 1000);
            buffer.view.dispatch({});
        }
        expect(tokens()).toContain("const");
        expect(await loop.saveNow()).toBe(true);
        expect(buffer.getText()).toBe(expected);
        expect(Buffer.from(store.read(note.id)!.text)).toEqual(Buffer.from(expected));
        store.close();
        storeClosed = true;
        const reopened = NotesStore.open(path);
        try {
            expect(Buffer.from(reopened.read(note.id)!.text)).toEqual(Buffer.from(expected));
        } finally {
            reopened.close();
        }
    } finally {
        loop?.stop();
        buffer?.destroy();
        parent.remove();
        if (!storeClosed) store.close();
        rmSync(root, { recursive: true, force: true });
        restore();
    }
});
