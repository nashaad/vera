import { expect, jest, spyOn, test } from "bun:test";
import { Database } from "bun:sqlite";
import { existsSync, mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { activate } from "../../../extensions/notes/extension.ts";
import { ImageHost } from "../../../extensions/notes/image-host.ts";
import { DELETED_RETENTION_MS, NoteNotFoundError, NotesStore } from "../../../extensions/notes/store.ts";
import { UploadStaging } from "../../../extensions/notes/upload-staging.ts";
import { includedExtensions } from "../../../src/extensions/included.ts";
import { loadExtensionManifest } from "../../../src/extensions/manifest.ts";
import { startExtensionRegistry } from "../../../src/extensions/registry.ts";
import type { VeraExtensionRequestContext, VeraExtensionRequestHandler } from "../../../src/sdk/extensions.ts";

const context: VeraExtensionRequestContext = {
    signal: new AbortController().signal,
    origin: { kind: "extension-page", extensionId: "vera.notes", pageId: "notes" },
};

function activateAt(profile: string) {
    const handlers = new Map<string, VeraExtensionRequestHandler>();
    let dispose: (() => void | Promise<void>) | undefined;
    activate({
        storage: { profile, machine: profile },
        requests: { handle: (name: string, handler: VeraExtensionRequestHandler) => handlers.set(name, handler) },
        onDispose: (callback: () => void | Promise<void>) => { dispose = callback; },
    } as never);
    return {
        handlers,
        async dispose() { await dispose?.(); },
    };
}

test("@core the notes extension is included with its page and no tools", () => {
    const extension = includedExtensions().find((entry) => entry.id === "vera.notes");
    expect(extension?.core).toBe(false);
    const { manifest } = loadExtensionManifest(extension!.path);
    expect(manifest.id).toBe("vera.notes");
    expect(manifest.version).toBe("0.1.0");
    expect(manifest.capabilities).toEqual(["requests.handle"]);
    expect(manifest.openRequests).toEqual(["read", "save", "head", "changes"]);
    expect(manifest.contributes.pages).toEqual([
        { id: "notes", label: "Notes", server: "page-server.ts", browser: "page.ts", pane: true },
        { id: "editor-preview", label: "Notes editor", server: "preview-server.ts", browser: "preview-page.ts", pane: true },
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
    const names = [
        "image-upload-start", "image-upload-image", "image-upload-abort", "image-upload-finish",
        "image-upload-result", "image-lookup", "export-meta", "export-links", "export-chunk", "export-close",
        "list", "read", "head", "changes", "save", "create", "rename", "delete", "resolve-link",
        "backlinks", "broken-links", "block-id", "restore-block", "history", "revision", "restore",
        "conflicts", "resolve",
    ];
    try {
        expect([...extension.handlers.keys()]).toEqual(names);
        for (const name of names) {
            try {
                await extension.handlers.get(name)!({}, context);
            } catch (error) {
                expect(error).not.toBeInstanceOf(TypeError);
            }
        }
    } finally {
        await extension.dispose();
        rmSync(root, { recursive: true, force: true });
    }
});

test("@core activation and disposal without a request leave the Notes store unopened", async () => {
    const root = mkdtempSync(join(tmpdir(), "vera-notes-idle-"));
    jest.useFakeTimers();
    const open = spyOn(NotesStore, "open");
    const close = spyOn(NotesStore.prototype, "close");
    const timers = spyOn(globalThis, "setTimeout");
    try {
        const extension = activateAt(join(root, "profile"));
        expect(extension.handlers.size).toBeGreaterThan(0);
        expect(existsSync(join(root, "profile", "notes.db"))).toBe(false);
        expect(open).not.toHaveBeenCalled();
        expect(timers).not.toHaveBeenCalled();
        await extension.dispose();
        expect(close).not.toHaveBeenCalled();
        expect(existsSync(join(root, "profile", "notes.db"))).toBe(false);
    } finally {
        timers.mockRestore();
        close.mockRestore();
        open.mockRestore();
        jest.useRealTimers();
        rmSync(root, { recursive: true, force: true });
    }
});

test("@core concurrent first requests share a file-backed open and cleanup starts after the response", async () => {
    const root = mkdtempSync(join(tmpdir(), "vera-notes-first-"));
    const path = join(root, "notes.db");
    const orphan = join(root, "images", "img_01ARZ3NDEKTSV4RRFFQ69G5FAV");
    mkdirSync(join(root, "images"));
    writeFileSync(orphan, "orphan");
    const old = new Date(Date.now() - 2 * 24 * 60 * 60 * 1000);
    utimesSync(orphan, old, old);
    const before = NotesStore.open(path);
    const expired = before.create({ title: "Old chart", text: "buried", author: "person" });
    before.delete(expired.id, Date.now() - DELETED_RETENTION_MS - 1);
    before.close();
    jest.useFakeTimers();
    const open = spyOn(NotesStore, "open");
    const close = spyOn(NotesStore.prototype, "close");
    const orphans = spyOn(ImageHost.prototype, "cleanupOrphans");
    const results = spyOn(ImageHost.prototype, "cleanupResults");
    const staging = spyOn(UploadStaging.prototype, "cleanStale");
    const purge = spyOn(ImageHost.prototype, "purgeBatch");
    const timers = spyOn(globalThis, "setTimeout");
    const extension = activateAt(root);
    const database = new Database(path, { readonly: true });
    let disposed = false;
    try {
        const list = extension.handlers.get("list")!;
        const create = extension.handlers.get("create")!;
        const pending = [list({}, context), create({ title: "Crow", text: "treasure" }, context), list({}, context)];
        expect(open).not.toHaveBeenCalled();
        const [first, created, last] = await Promise.all(pending);
        expect(first).toEqual({ notes: [], next_cursor: null });
        expect(created).toEqual({ id: expect.stringMatching(/^note_/) });
        expect(last).toMatchObject({ notes: [{ title: "Crow" }] });
        expect(open).toHaveBeenCalledTimes(1);
        expect(orphans).not.toHaveBeenCalled();
        expect(results).not.toHaveBeenCalled();
        expect(staging).not.toHaveBeenCalled();
        expect(purge).not.toHaveBeenCalled();
        expect(existsSync(orphan)).toBe(true);
        expect(database.query("SELECT id FROM documents WHERE id = ?").get(expired.id)).not.toBeNull();

        jest.advanceTimersByTime(0);
        expect(orphans).toHaveBeenCalledTimes(1);
        expect(results).toHaveBeenCalledTimes(1);
        expect(staging).toHaveBeenCalledTimes(1);
        expect(purge).toHaveBeenCalledTimes(1);
        expect(existsSync(orphan)).toBe(false);
        expect(database.query("SELECT id FROM documents WHERE id = ?").get(expired.id)).toBeNull();
        expect(timers.mock.calls.some((call) => call[1] === 60 * 60 * 1000)).toBe(true);
        jest.advanceTimersByTime(60 * 60 * 1000);
        expect(purge).toHaveBeenCalledTimes(2);
        expect(orphans).toHaveBeenCalledTimes(1);
        expect(results).toHaveBeenCalledTimes(1);
        expect(staging).toHaveBeenCalledTimes(1);
        await extension.dispose();
        disposed = true;
        expect(close).toHaveBeenCalledTimes(1);
        jest.advanceTimersByTime(60 * 60 * 1000);
        expect(purge).toHaveBeenCalledTimes(2);
    } finally {
        if (!disposed) await extension.dispose();
        database.close();
        timers.mockRestore();
        purge.mockRestore();
        staging.mockRestore();
        results.mockRestore();
        orphans.mockRestore();
        close.mockRestore();
        open.mockRestore();
        jest.useRealTimers();
        rmSync(root, { recursive: true, force: true });
    }
});

test("@core a failed first open is shared and the next request retries", async () => {
    const root = mkdtempSync(join(tmpdir(), "vera-notes-retry-"));
    const profile = join(root, "profile");
    writeFileSync(profile, "not a directory");
    const open = spyOn(NotesStore, "open");
    const extension = activateAt(profile);
    try {
        const list = extension.handlers.get("list")!;
        const failures = await Promise.allSettled([list({}, context), list({}, context)]);
        expect(failures.map((result) => result.status)).toEqual(["rejected", "rejected"]);
        expect((failures[0] as PromiseRejectedResult).reason).toMatchObject({ code: "EEXIST" });
        expect((failures[0] as PromiseRejectedResult).reason).toBe((failures[1] as PromiseRejectedResult).reason);
        expect(open).toHaveBeenCalledTimes(1);
        rmSync(profile);
        expect(await list({}, context)).toEqual({ notes: [], next_cursor: null });
        expect(open).toHaveBeenCalledTimes(2);
        expect(existsSync(join(profile, "notes.db"))).toBe(true);
    } finally {
        await extension.dispose();
        open.mockRestore();
        rmSync(root, { recursive: true, force: true });
    }
});

test("a failed database migration closes the connection and allows retry", async () => {
    const root = mkdtempSync(join(tmpdir(), "vera-notes-migration-retry-"));
    const path = join(root, "notes.db");
    const seeded = new Database(path);
    seeded.exec("PRAGMA user_version = 99");
    seeded.close();
    const close = spyOn(Database.prototype, "close");
    const extension = activateAt(root);
    try {
        const list = extension.handlers.get("list")!;
        await expect(list({}, context)).rejects.toThrow("notes database schema 99 is newer than supported schema 6");
        expect(close).toHaveBeenCalledTimes(1);
        const repair = new Database(path);
        repair.exec("PRAGMA user_version = 0");
        repair.close();
        expect(await list({}, context)).toEqual({ notes: [], next_cursor: null });
    } finally {
        await extension.dispose();
        close.mockRestore();
        rmSync(root, { recursive: true, force: true });
    }
});

test("cleanup waits for an asynchronous first request to finish", async () => {
    const root = mkdtempSync(join(tmpdir(), "vera-notes-async-first-"));
    jest.useFakeTimers();
    const gate = Promise.withResolvers<void>();
    const started = Promise.withResolvers<void>();
    const image = spyOn(ImageHost.prototype, "image").mockImplementation(async () => {
        started.resolve();
        await gate.promise;
        return { ok: true };
    });
    const orphans = spyOn(ImageHost.prototype, "cleanupOrphans");
    const purge = spyOn(ImageHost.prototype, "purgeBatch");
    const extension = activateAt(root);
    try {
        const pending = extension.handlers.get("image-upload-image")!({}, context);
        await started.promise;
        jest.advanceTimersByTime(0);
        expect(orphans).not.toHaveBeenCalled();
        expect(purge).not.toHaveBeenCalled();
        gate.resolve();
        expect(await pending).toEqual({ ok: true });
        expect(orphans).not.toHaveBeenCalled();
        jest.advanceTimersByTime(0);
        expect(orphans).toHaveBeenCalledTimes(1);
        expect(purge).toHaveBeenCalledTimes(1);
    } finally {
        gate.resolve();
        await extension.dispose();
        purge.mockRestore();
        orphans.mockRestore();
        image.mockRestore();
        jest.useRealTimers();
        rmSync(root, { recursive: true, force: true });
    }
});

test("@core a failed first request preserves its error and schedules cleanup", async () => {
    const root = mkdtempSync(join(tmpdir(), "vera-notes-first-error-"));
    jest.useFakeTimers();
    const purge = spyOn(ImageHost.prototype, "purgeBatch");
    const extension = activateAt(root);
    try {
        expect(await extension.handlers.get("read")!({ id: "missing" }, context)).toEqual({
            notes_refusal: { status: 404, message: "note not found" },
        });
        expect(purge).not.toHaveBeenCalled();
        jest.advanceTimersByTime(0);
        expect(purge).toHaveBeenCalledTimes(1);
        expect(await extension.handlers.get("list")!({}, context)).toEqual({ notes: [], next_cursor: null });
    } finally {
        await extension.dispose();
        purge.mockRestore();
        jest.useRealTimers();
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
        const failure = await Promise.resolve(read({ id: "missing" }, external)).then(
            () => undefined,
            (error: unknown) => error,
        );
        expect(failure).toBeInstanceOf(NoteNotFoundError);
        expect(failure).toMatchObject({ message: "note not found" });
        expect(() => read({ id: "missing" }, undefined as never)).toThrow(NoteNotFoundError);
        const unexpected = new Error("private failure");
        const failingRead = spyOn(NotesStore.prototype, "read").mockImplementationOnce(() => { throw unexpected; });
        try {
            let thrown: unknown;
            try { read({ id: "missing" }, undefined as never); } catch (error) { thrown = error; }
            expect(thrown).toBe(unexpected);
        } finally {
            failingRead.mockRestore();
        }
    } finally {
        await extension.dispose();
        rmSync(root, { recursive: true, force: true });
    }
});

test("disposing while the first import is pending does not open the store", async () => {
    const root = mkdtempSync(join(tmpdir(), "vera-notes-import-close-"));
    const open = spyOn(NotesStore, "open");
    const close = spyOn(NotesStore.prototype, "close");
    const extension = activateAt(root);
    try {
        const pending = extension.handlers.get("list")!({}, context);
        await extension.dispose();
        await expect(pending).rejects.toThrow("Notes extension is closed");
        expect(open).not.toHaveBeenCalled();
        expect(close).not.toHaveBeenCalled();
        expect(existsSync(join(root, "notes.db"))).toBe(false);
    } finally {
        close.mockRestore();
        open.mockRestore();
        rmSync(root, { recursive: true, force: true });
    }
});

test("cleanup and purge timers do not keep the host alive", async () => {
    const root = mkdtempSync(join(tmpdir(), "vera-notes-unref-"));
    const timers = spyOn(globalThis, "setTimeout");
    const extension = activateAt(root);
    try {
        await extension.handlers.get("list")!({}, context);
        const handles = timers.mock.results.map((result) => result.value as ReturnType<typeof setTimeout>);
        expect(handles.length).toBeGreaterThanOrEqual(2);
        expect(handles.every((handle) => !handle.hasRef())).toBe(true);
        await Bun.sleep(20);
        const index = timers.mock.calls.findIndex((call) => call[1] === 60 * 60 * 1000);
        expect(index).toBeGreaterThanOrEqual(0);
        const hourly = timers.mock.results[index]!.value as ReturnType<typeof setTimeout>;
        expect(hourly.hasRef()).toBe(false);
    } finally {
        await extension.dispose();
        timers.mockRestore();
        rmSync(root, { recursive: true, force: true });
    }
});

test("disposing after the first response cancels the pending cleanup", async () => {
    const root = mkdtempSync(join(tmpdir(), "vera-notes-close-"));
    jest.useFakeTimers();
    const orphans = spyOn(ImageHost.prototype, "cleanupOrphans");
    const results = spyOn(ImageHost.prototype, "cleanupResults");
    const staging = spyOn(UploadStaging.prototype, "cleanStale");
    const purge = spyOn(ImageHost.prototype, "purgeBatch");
    const extension = activateAt(root);
    try {
        await extension.handlers.get("list")!({}, context);
        await extension.dispose();
        jest.advanceTimersByTime(60 * 60 * 1000);
        expect(orphans).not.toHaveBeenCalled();
        expect(results).not.toHaveBeenCalled();
        expect(staging).not.toHaveBeenCalled();
        expect(purge).not.toHaveBeenCalled();
    } finally {
        purge.mockRestore();
        staging.mockRestore();
        results.mockRestore();
        orphans.mockRestore();
        jest.useRealTimers();
        rmSync(root, { recursive: true, force: true });
    }
});
