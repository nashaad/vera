import { expect, jest, spyOn, test } from "bun:test";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { activate } from "../../../extensions/notes/extension.ts";
import { parseEndpoint } from "../../../extensions/notes/process-wire.ts";
import { NOTES_REQUESTS } from "../../../extensions/notes/request-names.ts";
import { openNotes } from "../../../extensions/notes/runtime.ts";
import { NotesRefusal } from "../../../extensions/notes/store/refusal.ts";
import { includedExtensions } from "../../../src/extensions/included.ts";
import { loadExtensionManifest } from "../../../src/extensions/manifest.ts";
import { startExtensionRegistry } from "../../../src/extensions/registry.ts";
import type { VeraExtensionRequestContext, VeraExtensionRequestHandler, VeraExtensionToolSpec } from "../../../src/sdk/extensions.ts";

const context: VeraExtensionRequestContext = {
    signal: new AbortController().signal,
    origin: { kind: "extension-page", extensionId: "vera.notes", pageId: "notes" },
};

function activateAt(profile: string) {
    const handlers = new Map<string, VeraExtensionRequestHandler>();
    const tools = new Map<string, VeraExtensionToolSpec>();
    let dispose: (() => void | Promise<void>) | undefined;
    activate({
        storage: { profile, machine: profile },
        requests: { handle: (name: string, handler: VeraExtensionRequestHandler) => handlers.set(name, handler) },
        tools: { register: (spec: VeraExtensionToolSpec) => tools.set(spec.name, spec) },
        onDispose: (callback: () => void | Promise<void>) => { dispose = callback; },
    } as never);
    return {
        handlers,
        tools,
        async dispose() { await dispose?.(); },
    };
}

test("@core the notes extension is included with its page and four tools, one on by default", () => {
    const extension = includedExtensions().find((entry) => entry.id === "vera.notes");
    expect(extension?.core).toBe(false);
    const { manifest } = loadExtensionManifest(extension!.path);
    expect(manifest.id).toBe("vera.notes");
    expect(manifest.version).toBe("0.1.0");
    expect(manifest.capabilities).toEqual(["tools.register", "requests.handle"]);
    expect(manifest.openRequests).toEqual(["read", "save", "head", "changes"]);
    expect(manifest.unreviewedTools).toEqual(["note_find", "note_read", "note_create", "note_patch"]);
    const root = mkdtempSync(join(tmpdir(), "vera-notes-tools-"));
    const { tools, dispose } = activateAt(root);
    expect([...tools.keys()]).toEqual(["note_find", "note_read", "note_create", "note_patch"]);
    expect(tools.get("note_read")?.enabledByDefault).toBeUndefined();
    expect(["note_find", "note_create", "note_patch"]
        .every((name) => tools.get(name)?.enabledByDefault === false)).toBe(true);
    void dispose();
    rmSync(root, { recursive: true, force: true });
    expect(manifest.contributes.pages).toEqual([
        { id: "notes", label: "Notes", server: "page-server.ts", browser: "page.ts", pane: true, preferred_area: "center" },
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
        const path = join(root, "extension-data", "vera.notes", "notes.db");
        expect(existsSync(path)).toBe(false);
        expect(await registry.handleRequest("vera.notes", "list", {}, context.signal)).toEqual({ notes: [], next_cursor: null });
        expect(existsSync(path)).toBe(true);
    } finally {
        await registry.close();
        rmSync(root, { recursive: true, force: true });
    }
});

test("all Notes request names remain registered and routable", async () => {
    const root = mkdtempSync(join(tmpdir(), "vera-notes-routes-"));
    const extension = activateAt(root);
    const runtime = openNotes(root);
    const names = [
        "image-lookup", "image-upload", "export-meta", "export-chunk", "export-close",
        "library", "discover", "list", "read", "read-page", "find", "head", "changes", "save", "create", "patch", "rename", "delete", "trash", "resolve-link",
        "backlinks", "suggest-titles", "broken-links", "block-id", "restore-block", "history", "revision", "restore",
        "conflicts", "resolve", "endpoint", "view",
    ];
    try {
        expect([...extension.handlers.keys()]).toEqual(names);
        for (const name of NOTES_REQUESTS) {
            try {
                await runtime.handle(name, {}, context);
            } catch (error) {
                expect(error).not.toBeInstanceOf(TypeError);
            }
        }
    } finally {
        runtime.dispose();
        await extension.dispose();
        rmSync(root, { recursive: true, force: true });
    }
});

test("@core activation and disposal without a request leave the Notes store unopened", async () => {
    const root = mkdtempSync(join(tmpdir(), "vera-notes-idle-"));
    jest.useFakeTimers();
    const timers = spyOn(globalThis, "setTimeout");
    try {
        const extension = activateAt(join(root, "profile"));
        expect(extension.handlers.size).toBeGreaterThan(0);
        expect(existsSync(join(root, "profile", "notes.db"))).toBe(false);
        expect(timers).not.toHaveBeenCalled();
        await extension.dispose();
        expect(existsSync(join(root, "profile", "notes.db"))).toBe(false);
    } finally {
        timers.mockRestore();
        jest.useRealTimers();
        rmSync(root, { recursive: true, force: true });
    }
});

test("@core a failed first open is shared and the next request retries", async () => {
    const root = mkdtempSync(join(tmpdir(), "vera-notes-retry-"));
    const profile = join(root, "profile");
    writeFileSync(profile, "not a directory");
    const extension = activateAt(profile);
    try {
        const list = extension.handlers.get("list")!;
        const failures = await Promise.allSettled([list({}, context), list({}, context)]);
        expect(failures.map((result) => result.status)).toEqual(["rejected", "rejected"]);
        expect((failures[0] as PromiseRejectedResult).reason.message).toContain("Notes could not open: EEXIST");
        expect((failures[0] as PromiseRejectedResult).reason).toBe((failures[1] as PromiseRejectedResult).reason);
        rmSync(profile);
        expect(await list({}, context)).toEqual({ notes: [], next_cursor: null });
        expect(existsSync(join(profile, "notes.db"))).toBe(true);
    } finally {
        await extension.dispose();
        rmSync(root, { recursive: true, force: true });
    }
});

test("@core a missing note still rejects for other or absent origins", async () => {
    const root = mkdtempSync(join(tmpdir(), "vera-notes-external-error-"));
    const extension = activateAt(root);
    const external: VeraExtensionRequestContext = {
        signal: context.signal,
        origin: { kind: "host-extension" },
        caller: "acme.editor",
    };
    try {
        const read = extension.handlers.get("read")!;
        for (const origin of [external, undefined]) {
            const failure = await Promise.resolve(read({ id: "missing" }, origin as never)).then(
                () => undefined,
                (error: unknown) => error,
            );
            expect(failure).toBeInstanceOf(NotesRefusal);
            expect(failure).toMatchObject({ message: "note not found", status: 404 });
        }
        expect(await read({ id: "missing" }, context)).toEqual({ notes_refusal: { status: 404, message: "note not found" } });
    } finally {
        await extension.dispose();
        rmSync(root, { recursive: true, force: true });
    }
});

test("disposing while the Notes process starts rejects the pending request", async () => {
    const root = mkdtempSync(join(tmpdir(), "vera-notes-start-close-"));
    const extension = activateAt(root);
    try {
        const pending = extension.handlers.get("list")!({}, context);
        await extension.dispose();
        await expect(pending).rejects.toThrow("Notes extension is closed");
        await expect(extension.handlers.get("list")!({}, context)).rejects.toThrow("Notes extension is closed");
    } finally {
        rmSync(root, { recursive: true, force: true });
    }
});

function forge(token: string): string {
    const at = token.length - 10;
    return `${token.slice(0, at)}${token[at] === "A" ? "B" : "A"}${token.slice(at + 1)}`;
}

test("@core the Notes process address is handed only to Notes pages", async () => {
    const root = mkdtempSync(join(tmpdir(), "vera-notes-endpoint-"));
    const extension = activateAt(root);
    const endpoint = extension.handlers.get("endpoint")!;
    try {
        for (const origin of [
            { signal: context.signal, origin: { kind: "host-extension" }, caller: "acme.editor" },
            { signal: context.signal, origin: { kind: "annex-page-server" }, caller: "acme.editor" },
            { signal: context.signal, origin: { kind: "extension-page", extensionId: "acme.editor", pageId: "notes" } },
            undefined,
        ]) {
            await expect(Promise.resolve().then(() => endpoint(null, origin as never))).rejects.toThrow("only for Notes pages");
        }
        const address = parseEndpoint(await endpoint(null, context));
        expect(address.url).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/);
        const listed = await fetch(`${address.url}/r/list`, {
            method: "POST",
            headers: { authorization: `Bearer ${address.token}` },
            body: "{}",
        });
        expect(await listed.json()).toEqual({ value: { notes: [], next_cursor: null } });
        const forged = await fetch(`${address.url}/r/list`, {
            method: "POST",
            headers: { authorization: `Bearer ${forge(address.token)}` },
            body: "{}",
        });
        expect(forged.status).toBe(401);
    } finally {
        await extension.dispose();
        rmSync(root, { recursive: true, force: true });
    }
});
