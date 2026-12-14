import { expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { activate } from "../../../extensions/notes/extension.ts";
import { includedExtensions } from "../../../src/extensions/included.ts";
import type { VeraExtensionRequestHandler } from "../../../src/sdk/extensions.ts";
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
        const created = await registry.handlePageRequest("vera.notes", "notes", "create", { title: "Crow", text: "one" }, signal) as { id: string };
        await registry.handleRequest("vera.notes", "save", {
            id: created.id, base_rev: 1, text: "forged", origin: { kind: "extension-page", extensionId: "vera.notes", pageId: "notes" },
        }, signal);
        expect(() => registry.handlePageRequest("vera.notes", "other", "save", { id: created.id, base_rev: 1, text: "forged" }, signal))
            .toThrow("has no running page");
        await registry.handlePageRequest("vera.notes", "notes", "save", { id: created.id, base_rev: 2, text: "two" }, signal);
        await registry.handleRequest("acme.editor", "save-note", {
            id: created.id, base_rev: 3, text: "three", caller: "acme.fake", author: "person",
        }, signal);
        await registry.callAnnexRequest("acme.editor", "vera.notes", "save", {
            id: created.id, base_rev: 4, text: "four", caller: "acme.fake", author: "person",
        }, signal);
        expect(await registry.handleRequest("acme.editor", "read-note", { id: created.id }, signal))
            .toEqual({ rev: 5, title: "Crow", text: "four" });
        const database = new Database(join(root, "extension-data", "vera.notes", "notes.db"), { readonly: true });
        try {
            const authors = database.query<{ author: string }, [string]>(
                "SELECT author FROM revisions WHERE doc = ? ORDER BY rev",
            ).all(created.id);
            expect(authors.map(({ author }) => author)).toEqual(["person", "host", "person", "editor:acme.editor", "editor:acme.editor"]);
        } finally {
            database.close();
        }
    } finally {
        await registry.close();
        rmSync(root, { recursive: true, force: true });
    }
});

test("@core Notes attributes create, restore and resolution to the verified origin", async () => {
    const root = mkdtempSync(join(tmpdir(), "vera-notes-write-origin-"));
    const handlers = new Map<string, VeraExtensionRequestHandler>();
    let dispose: (() => void | Promise<void>) | undefined;
    try {
        activate({
            storage: { profile: root, machine: root },
            requests: { handle: (name: string, handler: VeraExtensionRequestHandler) => handlers.set(name, handler) },
            tools: { register: () => {} },
            onDispose: (callback: () => void | Promise<void>) => { dispose = callback; },
        } as never);
        const signal = AbortSignal.timeout(10_000);
        const page = { signal, origin: { kind: "extension-page" as const, extensionId: "vera.notes", pageId: "notes" } };
        const editor = { signal, origin: { kind: "host-extension" as const }, caller: "acme.editor" };
        const resolver = { signal, origin: { kind: "annex-page-server" as const }, caller: "acme.resolver" };
        const note = await handlers.get("create")!({ title: "Chart", text: "first", author: "person" }, editor) as { id: string };
        await handlers.get("save")!({ id: note.id, base_rev: 1, text: "second" }, page);
        expect(await handlers.get("restore")!({ id: note.id, rev: 1, author: "person" }, editor)).toEqual({ rev: 3 });
        await handlers.get("save")!({ id: note.id, base_rev: 3, text: "shore" }, page);
        const late = await handlers.get("save")!({ id: note.id, base_rev: 3, text: "sail" }, editor) as { conflicts: { id: number; author: string; keptAuthor: string | null }[] };
        expect(late.conflicts).toMatchObject([{ author: "editor:acme.editor", keptAuthor: "person" }]);
        expect(await handlers.get("resolve")!({ conflict: late.conflicts[0]!.id, choice: "mine", author: "person" }, resolver)).toEqual({ rev: 5 });
        const history = await handlers.get("history")!({ id: note.id }, page) as { revisions: { author: string }[] };
        expect(history.revisions.map(revision => revision.author)).toEqual([
            "editor:acme.resolver", "person", "editor:acme.editor", "person", "editor:acme.editor",
        ]);
        for (const [name, payload] of [
            ["create", { title: "Chart", text: "text" }],
            ["restore", { id: note.id, rev: 1 }],
            ["resolve", { conflict: late.conflicts[0]!.id, choice: "theirs" }],
        ] as const) {
            await expect(handlers.get(name)!(payload, { signal } as never)).rejects.toThrow("Notes save requires an identified origin");
        }
    } finally {
        if (dispose !== undefined) await dispose();
        rmSync(root, { recursive: true, force: true });
    }
});

test("@core Notes paragraph revisions use the host-verified origin", async () => {
    const root = mkdtempSync(join(tmpdir(), "vera-notes-paragraph-author-"));
    const handlers = new Map<string, VeraExtensionRequestHandler>();
    let dispose: (() => void | Promise<void>) | undefined;
    try {
        activate({
            storage: { profile: root, machine: root },
            requests: { handle: (name: string, handler: VeraExtensionRequestHandler) => handlers.set(name, handler) },
            tools: { register: () => {} },
            onDispose: (callback: () => void | Promise<void>) => { dispose = callback; },
        } as never);
        const signal = AbortSignal.timeout(10_000);
        const page = { signal, origin: { kind: "extension-page" as const, extensionId: "vera.notes", pageId: "notes" } };
        const editor = { signal, caller: "acme.editor", origin: { kind: "host-extension" as const } };
        const note = await handlers.get("create")!({ title: "Chart", text: "first\n\nsecond\n" }, page) as { id: string };
        const writeRequests = [
            ["create", { title: "No origin", text: "" }],
            ["rename", { id: note.id, title: "Anonymous rename" }],
            ["delete", { id: note.id }],
            ["block-id", { id: note.id, base_rev: 1, paragraph: 0 }],
            ["restore-block", { id: note.id, block_id: "missing" }],
            ["restore", { id: note.id, rev: 1 }],
            ["resolve", { conflict: 1, choice: "mine" }],
        ] as const;
        for (const [name, payload] of writeRequests) {
            await expect(handlers.get(name)!(payload, { signal } as never)).rejects.toThrow("Notes save requires an identified origin");
        }
        const assigned = await handlers.get("block-id")!(
            { id: note.id, base_rev: 1, paragraph: 0, author: "person" }, editor,
        ) as { block_id: string; rev: number };
        expect(assigned.rev).toBe(2);
        await handlers.get("create")!({ title: "Reference", text: `[[Chart#^${assigned.block_id}]]` }, page);
        await handlers.get("save")!({ id: note.id, base_rev: 2, text: "second\n" }, page);
        const restored = await handlers.get("restore-block")!(
            { id: note.id, block_id: assigned.block_id, base_rev: 3, author: "person" }, editor,
        ) as { rev: number };
        expect(restored.rev).toBe(4);
        const history = await handlers.get("history")!({ id: note.id }, page) as { revisions: { author: string }[] };
        expect(history.revisions.map((revision) => revision.author)).toEqual([
            "editor:acme.editor", "person", "editor:acme.editor", "person",
        ]);
    } finally {
        if (dispose !== undefined) await dispose();
        rmSync(root, { recursive: true, force: true });
    }
});

test("@core Notes refuses an absent, unknown, or incomplete save origin", async () => {
    const root = mkdtempSync(join(tmpdir(), "vera-notes-origin-"));
    const handlers = new Map<string, VeraExtensionRequestHandler>();
    let dispose: (() => void | Promise<void>) | undefined;
    try {
        activate({
            storage: { profile: root, machine: root },
            requests: { handle: (name: string, handler: VeraExtensionRequestHandler) => handlers.set(name, handler) },
            tools: { register: () => {} },
            onDispose: (callback: () => void | Promise<void>) => { dispose = callback; },
        } as never);
        const signal = AbortSignal.timeout(10_000);
        const page = { signal, origin: { kind: "extension-page" as const, extensionId: "vera.notes", pageId: "notes" } };
        const note = await handlers.get("create")!({ title: "Chart", text: "first" }, page) as { id: string };
        const save = handlers.get("save")!;
        const payload = { id: note.id, base_rev: 1, text: "second" };
        for (const context of [
            undefined,
            { signal },
            { signal, origin: { kind: "host" }, caller: "acme.editor" },
            { signal, origin: { kind: "unknown" }, caller: "acme.editor" },
            { signal, origin: { kind: "host-extension" } },
            { signal, origin: { kind: "annex-page-server" }, caller: "../invalid" },
            { signal, origin: { kind: "extension-page", extensionId: "other.editor", pageId: "notes" } },
            { signal, origin: { kind: "extension-page", extensionId: "vera.notes", pageId: "other" } },
        ]) {
            await expect(save(payload, context as never)).rejects.toThrow("Notes save requires an identified origin");
        }
        expect(await handlers.get("read")!({ id: note.id }, page)).toEqual({ rev: 1, title: "Chart", text: "first" });
    } finally {
        if (dispose !== undefined) await dispose();
        rmSync(root, { recursive: true, force: true });
    }
});
