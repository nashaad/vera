import { expect, jest, spyOn, test } from "bun:test";
import { Database } from "bun:sqlite";
import { mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ImageHost } from "../../../extensions/notes/image-host.ts";
import { openNotes } from "../../../extensions/notes/runtime.ts";
import { DELETED_RETENTION_MS, NotesStore } from "../../../extensions/notes/store.ts";
import { UploadStaging } from "../../../extensions/notes/upload-staging.ts";
import type { VeraExtensionRequestContext } from "../../../src/sdk/extensions.ts";

const context: VeraExtensionRequestContext = {
    signal: new AbortController().signal,
    origin: { kind: "extension-page", extensionId: "vera.notes", pageId: "notes" },
};

test("@core cleanup starts after the first response and purges hourly until disposal", async () => {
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
    const close = spyOn(NotesStore.prototype, "close");
    const orphans = spyOn(ImageHost.prototype, "cleanupOrphans");
    const results = spyOn(ImageHost.prototype, "cleanupResults");
    const staging = spyOn(UploadStaging.prototype, "cleanStale");
    const purge = spyOn(ImageHost.prototype, "purgeBatch");
    const timers = spyOn(globalThis, "setTimeout");
    const runtime = openNotes(root);
    const database = new Database(path, { readonly: true });
    let disposed = false;
    try {
        expect(await runtime.handle("list", {}, context)).toEqual({ notes: [], next_cursor: null });
        expect(await runtime.handle("create", { title: "Crow", text: "treasure" }, context)).toEqual({ id: expect.stringMatching(/^note_/) });
        expect(await runtime.handle("list", {}, context)).toMatchObject({ notes: [{ title: "Crow" }] });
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
        runtime.dispose();
        disposed = true;
        expect(close).toHaveBeenCalledTimes(1);
        jest.advanceTimersByTime(60 * 60 * 1000);
        expect(purge).toHaveBeenCalledTimes(2);
    } finally {
        if (!disposed) runtime.dispose();
        database.close();
        timers.mockRestore();
        purge.mockRestore();
        staging.mockRestore();
        results.mockRestore();
        orphans.mockRestore();
        close.mockRestore();
        jest.useRealTimers();
        rmSync(root, { recursive: true, force: true });
    }
});

test("a failed database migration closes the connection and a later open succeeds", async () => {
    const root = mkdtempSync(join(tmpdir(), "vera-notes-migration-retry-"));
    const path = join(root, "notes.db");
    const seeded = new Database(path);
    seeded.exec("PRAGMA user_version = 99");
    seeded.close();
    const close = spyOn(Database.prototype, "close");
    try {
        expect(() => openNotes(root)).toThrow("notes database schema 99 is newer than supported schema 6");
        expect(close).toHaveBeenCalledTimes(1);
        const repair = new Database(path);
        repair.exec("PRAGMA user_version = 0");
        repair.close();
        const runtime = openNotes(root);
        expect(await runtime.handle("list", {}, context)).toEqual({ notes: [], next_cursor: null });
        runtime.dispose();
    } finally {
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
        return { ok: true } as never;
    });
    const orphans = spyOn(ImageHost.prototype, "cleanupOrphans");
    const purge = spyOn(ImageHost.prototype, "purgeBatch");
    const runtime = openNotes(root);
    try {
        const pending = runtime.handle("image-upload-image", {}, context);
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
        runtime.dispose();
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
    const runtime = openNotes(root);
    try {
        expect(await runtime.handle("read", { id: "missing" }, context)).toEqual({
            notes_refusal: { status: 404, message: "note not found" },
        });
        expect(purge).not.toHaveBeenCalled();
        jest.advanceTimersByTime(0);
        expect(purge).toHaveBeenCalledTimes(1);
        expect(await runtime.handle("list", {}, context)).toEqual({ notes: [], next_cursor: null });
    } finally {
        runtime.dispose();
        purge.mockRestore();
        jest.useRealTimers();
        rmSync(root, { recursive: true, force: true });
    }
});

test("an unexpected store failure reaches the caller unchanged", () => {
    const root = mkdtempSync(join(tmpdir(), "vera-notes-unexpected-"));
    const runtime = openNotes(root);
    const unexpected = new Error("private failure");
    const failingRead = spyOn(NotesStore.prototype, "read").mockImplementationOnce(() => { throw unexpected; });
    try {
        let thrown: unknown;
        try { runtime.handle("read", { id: "missing" }, { ...context, origin: { kind: "host-extension" }, caller: "acme.editor" }); } catch (error) { thrown = error; }
        expect(thrown).toBe(unexpected);
    } finally {
        failingRead.mockRestore();
        runtime.dispose();
        rmSync(root, { recursive: true, force: true });
    }
});

test("cleanup and purge timers do not keep the Notes process alive", async () => {
    const root = mkdtempSync(join(tmpdir(), "vera-notes-unref-"));
    const timers = spyOn(globalThis, "setTimeout");
    const runtime = openNotes(root);
    try {
        await runtime.handle("list", {}, context);
        await Bun.sleep(20);
        const handles = timers.mock.results.map((result) => result.value as ReturnType<typeof setTimeout>);
        const index = timers.mock.calls.findIndex((call) => call[1] === 60 * 60 * 1000);
        expect(index).toBeGreaterThanOrEqual(0);
        expect(handles.length).toBeGreaterThanOrEqual(2);
        expect(handles.every((handle) => !handle.hasRef())).toBe(true);
    } finally {
        runtime.dispose();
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
    const runtime = openNotes(root);
    try {
        await runtime.handle("list", {}, context);
        runtime.dispose();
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
