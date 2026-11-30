import { expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { includedExtensions } from "../../../src/extensions/included.ts";
import { startExtensionRegistry } from "../../../src/extensions/registry.ts";

test("@core Notes attributes editor saves to the verified caller", async () => {
    const root = mkdtempSync(join(tmpdir(), "vera-notes-editor-author-"));
    const editor = join(root, "editor");
    mkdirSync(editor);
    writeFileSync(join(editor, "vera.extension.json"), JSON.stringify({
        id: "acme.editor", version: "1", sdk: "1", entrypoint: "extension.ts",
        capabilities: ["requests.handle", "requests.call"],
    }));
    writeFileSync(join(editor, "extension.ts"), `
        export function activate(vera) {
            vera.requests.handle("save-note", payload => vera.requests.call("vera.notes", "save", payload));
            vera.requests.handle("read-note", payload => vera.requests.call("vera.notes", "read", payload));
        }
    `);
    const notes = includedExtensions().find((entry) => entry.id === "vera.notes")!;
    const registry = await startExtensionRegistry({
        extensions: [
            { path: notes.path, enabled: true, config: {} },
            { path: editor, enabled: true, config: {} },
        ],
        storageRoots: { profile: root, machine: join(root, "machine") },
        requestCallsAvailable: true,
    });
    try {
        const signal = AbortSignal.timeout(10_000);
        const created = await registry.handleRequest("vera.notes", "create", { title: "Crow", text: "one" }, signal) as { id: string };
        await registry.handleRequest("vera.notes", "save", { id: created.id, base_rev: 1, text: "two" }, signal);
        await registry.handleRequest("acme.editor", "save-note", {
            id: created.id, base_rev: 2, text: "three", caller: "acme.fake", author: "person",
        }, signal);
        expect(await registry.handleRequest("acme.editor", "read-note", { id: created.id }, signal))
            .toEqual({ rev: 3, title: "Crow", text: "three" });
        const database = new Database(join(root, "extension-data", "vera.notes", "notes.db"), { readonly: true });
        try {
            const authors = database.query<{ author: string }, [string]>(
                "SELECT author FROM revisions WHERE doc = ? ORDER BY rev",
            ).all(created.id);
            expect(authors.map(({ author }) => author)).toEqual(["person", "person", "editor:acme.editor"]);
        } finally {
            database.close();
        }
    } finally {
        await registry.close();
        rmSync(root, { recursive: true, force: true });
    }
});
