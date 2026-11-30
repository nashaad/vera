import { join } from "node:path";
import { ImageHost } from "./image-host.ts";
import type { VeraExtensionApi, VeraExtensionRequestContext } from "../../src/sdk/extensions.ts";
import { isExtensionId } from "../../src/extensions/extension-id.ts";
import { ConflictChangedError, ConflictUnanchoredError, NoteNotFoundError, NotesStore } from "./store.ts";
import type { JsonValue } from "../../src/sdk/hooks.ts";
import type { NoteCursor } from "./types.ts";

const PURGE_INTERVAL_MS = 60 * 60 * 1000;

export function activate(vera: VeraExtensionApi): void {
    const store = NotesStore.open(join(vera.storage.profile, "notes.db"));
    const images = new ImageHost(store, vera.storage.profile);
    try { images.cleanupOrphans(); } catch (error) { console.error("Notes image cleanup failed:", error); }
    try { images.cleanupResults(); } catch (error) { console.error("Notes result cleanup failed:", error); }
    vera.requests.handle("image-upload-start", (payload) => images.start(payload) as JsonValue);
    vera.requests.handle("image-upload-image", async (payload) => await images.image(payload) as JsonValue);
    vera.requests.handle("image-upload-abort", (payload) => images.abort(payload) as JsonValue);
    vera.requests.handle("image-upload-finish", async (payload, context) => await images.upload(payload, saveAuthor(context)) as JsonValue);
    vera.requests.handle("image-upload-result", (payload) => images.result(payload) as JsonValue);
    vera.requests.handle("image-lookup", (payload) => images.lookup(payload) as JsonValue);
    vera.requests.handle("export-meta", (payload) => images.meta(payload) as JsonValue);
    vera.requests.handle("export-links", (payload) => images.links(payload) as JsonValue);
    vera.requests.handle("export-chunk", (payload) => images.chunk(payload) as JsonValue);
    vera.requests.handle("export-close", (payload) => images.closeExport(payload) as JsonValue);
    let stopped = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const purge = (): void => {
        let delay = PURGE_INTERVAL_MS;
        try {
            if (images.purgeBatch().more) delay = 0;
        } catch (error) {
            console.error("Notes cleanup failed:", error);
        }
        if (!stopped) {
            timer = setTimeout(purge, delay);
            timer.unref();
        }
    };
    vera.onDispose(() => {
        stopped = true;
        if (timer !== undefined) clearTimeout(timer);
        try { images.dispose(); } catch (error) { console.error("Notes result cleanup failed:", error); }
        store.close();
    });
    vera.requests.handle("list", (payload) => {
        const input = record(payload);
        if (input.query !== undefined && typeof input.query !== "string") throw new Error("invalid query");
        if (input.limit !== undefined && typeof input.limit !== "number") throw new Error("invalid limit");
        let cursor: NoteCursor | undefined;
        if (input.cursor !== undefined && input.cursor !== null) {
            const value = record(input.cursor);
            if (typeof value.updatedAt !== "number" || typeof value.id !== "string") throw new Error("invalid note cursor");
            cursor = { updatedAt: value.updatedAt, id: value.id };
        }
        const options = { cursor, limit: input.limit as number | undefined };
        const result = typeof input.query === "string" && input.query.trim() !== ""
            ? store.search(input.query, options) : store.list(options);
        return { notes: result.notes, next_cursor: result.nextCursor } as unknown as JsonValue;
    });
    vera.requests.handle("read", (payload) => {
        const note = store.read(stringField(record(payload), "id"));
        if (note === undefined) throw new NoteNotFoundError();
        return { rev: note.headRev, title: note.title, text: note.text };
    });
    vera.requests.handle("head", (payload) => store.headState(stringField(record(payload), "id")));
    vera.requests.handle("changes", (payload) => {
        const input = record(payload);
        if (typeof input.from !== "number") throw new Error("invalid base revision");
        return store.changes(stringField(input, "id"), input.from) as unknown as JsonValue;
    });
    vera.requests.handle("save", (payload, context) => {
        const input = record(payload);
        if (typeof input.base_rev !== "number") throw new Error("invalid base revision");
        const author = saveAuthor(context);
        return store.save({ id: stringField(input, "id"), baseRev: input.base_rev, text: stringField(input, "text"), author }) as unknown as JsonValue;
    });
    vera.requests.handle("create", (payload, context) => {
        const input = record(payload);
        return store.create({ title: stringField(input, "title"), text: stringField(input, "text"), author: saveAuthor(context) }) as unknown as JsonValue;
    });
    vera.requests.handle("rename", (payload) => {
        const input = record(payload);
        const note = store.rename(stringField(input, "id"), stringField(input, "title"));
        if (note === undefined) throw new NoteNotFoundError();
        return note as unknown as JsonValue;
    });
    vera.requests.handle("delete", (payload) => ({ deleted: store.delete(stringField(record(payload), "id")) }));
    vera.requests.handle("history", (payload) => {
        const input = record(payload);
        const id = stringField(input, "id");
        if (store.read(id) === undefined) throw new NoteNotFoundError();
        const result = store.history(id, {
            before: optionalPositiveInteger(input, "before"),
            limit: optionalPositiveInteger(input, "limit"),
        });
        return { revisions: result.revisions, next_before: result.nextBefore } as unknown as JsonValue;
    });
    vera.requests.handle("revision", (payload) => {
        const input = record(payload);
        return { text: store.revision(stringField(input, "id"), positiveInteger(input, "rev")) };
    });
    vera.requests.handle("restore", (payload, context) => {
        const input = record(payload);
        const result = store.restore({ id: stringField(input, "id"), rev: positiveInteger(input, "rev"), author: saveAuthor(context) });
        return { rev: result.rev };
    });
    vera.requests.handle("conflicts", (payload) => {
        const input = record(payload);
        const state = stringField(input, "state");
        if (state !== "open" && state !== "resolved") throw new Error("invalid state");
        const result = store.conflicts(stringField(input, "id"), {
            state,
            before: optionalPositiveInteger(input, "before"),
            limit: optionalPositiveInteger(input, "limit"),
        });
        return { conflicts: result.conflicts, next_before: result.nextBefore } as unknown as JsonValue;
    });
    vera.requests.handle("resolve", (payload, context): JsonValue => {
        const input = record(payload);
        const choice = stringField(input, "choice");
        if (choice !== "theirs" && choice !== "mine" && choice !== "suggested" && choice !== "edited") {
            throw new Error("invalid choice");
        }
        const text = choice === "edited" ? stringField(input, "text") : undefined;
        try {
            return store.resolve({ conflict: positiveInteger(input, "conflict"), choice, text, author: saveAuthor(context) });
        } catch (error) {
            if (error instanceof ConflictChangedError) {
                return { error: error.code, current_text: error.currentText };
            }
            if (error instanceof ConflictUnanchoredError) {
                return { error: error.code };
            }
            throw error;
        }
    });
    purge();
}

function saveAuthor(context: VeraExtensionRequestContext): string {
    const origin = context?.origin;
    if (origin?.kind === "extension-page" && origin.extensionId === "vera.notes" && origin.pageId === "notes") {
        return "person";
    }
    if ((origin?.kind === "host-extension" || origin?.kind === "annex-page-server")
        && typeof context.caller === "string" && isExtensionId(context.caller)) {
        return `editor:${context.caller}`;
    }
    throw new Error("Notes save requires an identified origin");
}

function record(value: unknown): Record<string, unknown> {
    if (value === null || typeof value !== "object" || Array.isArray(value)) throw new Error("invalid request");
    return value as Record<string, unknown>;
}

function stringField(input: Record<string, unknown>, field: string): string {
    const value = input[field];
    if (typeof value !== "string") throw new Error(`invalid ${field}`);
    return value;
}

function positiveInteger(input: Record<string, unknown>, field: string): number {
    const value = input[field];
    if (typeof value !== "number" || !Number.isSafeInteger(value) || value <= 0) throw new Error(`invalid ${field}`);
    return value;
}

function optionalPositiveInteger(input: Record<string, unknown>, field: string): number | undefined {
    return input[field] === undefined || input[field] === null ? undefined : positiveInteger(input, field);
}
