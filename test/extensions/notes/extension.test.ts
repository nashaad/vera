import { expect, test } from "bun:test";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { activate } from "../../../extensions/notes/extension.ts";
import { DELETED_RETENTION_MS, NotesStore } from "../../../extensions/notes/store.ts";
import { includedExtensions } from "../../../src/extensions/included.ts";
import { loadExtensionManifest } from "../../../src/extensions/manifest.ts";
import { startExtensionRegistry } from "../../../src/extensions/registry.ts";

test("@core the notes extension is included with its page and no tools", () => {
    const extension = includedExtensions().find((entry) => entry.id === "vera.notes");
    expect(extension?.core).toBe(false);
    const { manifest } = loadExtensionManifest(extension!.path);
    expect(manifest.id).toBe("vera.notes");
    expect(manifest.version).toBe("0.1.0");
    expect(manifest.capabilities).toEqual(["requests.handle"]);
    expect(manifest.openRequests).toEqual(["read", "save", "head", "changes", "block-id"]);
    expect(manifest.contributes.pages).toEqual([
        { id: "notes", label: "Notes", server: "page-server.ts", browser: "page.ts", pane: true },
    ]);
});

test("the host registry activates the included extension in its own storage", async () => {
    const root = mkdtempSync(join(tmpdir(), "vera-notes-registry-"));
    const path = includedExtensions().find((entry) => entry.id === "vera.notes")!.path;
    const failures: string[] = [];
    const registry = await startExtensionRegistry({
        extensions: [{ path, enabled: true, config: {} }],
        storageRoots: { profile: root, machine: join(root, "machine") },
        onFailure: (failure) => failures.push(failure.message),
    });
    try {
        expect(failures).toEqual([]);
        expect(registry.extensionIds()).toEqual(["vera.notes"]);
        expect(existsSync(join(root, "extension-data", "vera.notes", "notes.db"))).toBe(true);
    } finally {
        await registry.close();
        rmSync(root, { recursive: true, force: true });
    }
});

test("activation opens its profile database, purges expired notes and closes on disposal", async () => {
    const root = mkdtempSync(join(tmpdir(), "vera-notes-extension-"));
    const profile = join(root, "extension-data", "vera.notes");
    const path = join(profile, "notes.db");
    const before = NotesStore.open(path);
    const expired = before.create({ title: "Old chart", text: "buried", author: "person" });
    const kept = before.create({ title: "New chart", text: "treasure", author: "person" });
    before.delete(expired.id, Date.now() - DELETED_RETENTION_MS - 1);
    before.close();
    let dispose: (() => void | Promise<void>) | undefined;
    try {
        activate({
            storage: { profile, machine: join(root, "machine") },
            requests: { handle: () => {} },
            onDispose: (callback: () => void | Promise<void>) => { dispose = callback; },
        } as never);
        expect(existsSync(path)).toBe(true);
        const check = NotesStore.open(path);
        try {
            expect(check.read(expired.id, { includeDeleted: true })).toBeUndefined();
            expect(check.search("treasure").notes[0]?.id).toBe(kept.id);
        } finally {
            check.close();
        }
        expect(dispose).toBeDefined();
        await dispose!();
        dispose = undefined;
        const after = NotesStore.open(path);
        try {
            expect(after.read(kept.id)?.text).toBe("treasure");
        } finally {
            after.close();
        }
    } finally {
        if (dispose !== undefined) await dispose();
        rmSync(root, { recursive: true, force: true });
    }
});
