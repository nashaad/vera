import { join } from "node:path";
import { validateConflictUpdates } from "./conflict-updates.ts";
import type { NotesRequestName } from "./request-names.ts";
import { ImageHost } from "./image-host.ts";
import type { VeraExtensionRequestContext, VeraExtensionRequestHandler } from "../../src/sdk/extensions.ts";
import { isExtensionId } from "../../src/extensions/extension-id.ts";
import { ConflictAlreadyResolvedError, ConflictChangedError, ConflictNotFoundError, ConflictUnanchoredError, NoteNotFoundError, NotesStore, ParagraphChangedError } from "./store.ts";
import type { JsonValue } from "../../src/sdk/hooks.ts";
import type { NoteCursor } from "./types.ts";
import { parseWikiTarget } from "./link-target.ts";
import { NotesRefusal } from "./store/refusal.ts";
import { pageRefusal } from "./page-refusal.ts";
import { SEARCH_LIMIT_MESSAGE, searchWords } from "./search-query.ts";
import { MAX_NOTE_BYTES } from "./limits.ts";

const PURGE_INTERVAL_MS = 60 * 60 * 1000;

export interface NotesRuntime {
    handle(name: NotesRequestName, payload: JsonValue, context: VeraExtensionRequestContext): JsonValue | Promise<JsonValue>;
    dispose(): void;
}

export function openNotes(profile: string): NotesRuntime {
    const store = NotesStore.open(join(profile, "notes.db"));
    let images: ImageHost;
    try {
        images = new ImageHost(store, profile);
    } catch (error) {
        store.close();
        throw error;
    }
    const handlers = new Map<NotesRequestName, VeraExtensionRequestHandler>();
    const register = (name: NotesRequestName, handler: VeraExtensionRequestHandler): void => { handlers.set(name, handler); };
    register("image-upload-start", (payload) => images.start(payload) as JsonValue);
    register("image-upload-image", async (payload) => await images.image(payload) as JsonValue);
    register("image-upload-abort", (payload) => images.abort(payload) as JsonValue);
    register("image-upload-finish", async (payload, context) => await images.upload(payload, saveAuthor(context)) as JsonValue);
    register("image-upload-result", (payload) => images.result(payload) as JsonValue);
    register("image-lookup", (payload) => images.lookup(payload) as JsonValue);
    register("export-meta", (payload) => images.meta(payload) as JsonValue);
    register("export-links", (payload) => images.links(payload) as JsonValue);
    register("export-chunk", (payload) => images.chunk(payload) as JsonValue);
    register("export-close", (payload) => images.closeExport(payload) as JsonValue);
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
    register("library", payload => store.library(record(payload)) as unknown as JsonValue);
    register("discover", payload => store.discover(record(payload)) as unknown as JsonValue);
    register("list", (payload) => {
        const input = record(payload);
        if (input.query !== undefined && typeof input.query !== "string") throw new NotesRefusal("invalid query", 400);
        if (typeof input.query === "string" && searchWords(input.query) === undefined) throw new NotesRefusal(SEARCH_LIMIT_MESSAGE, 400);
        if (input.limit !== undefined && typeof input.limit !== "number") throw new NotesRefusal("invalid limit", 400);
        let cursor: NoteCursor | undefined;
        if (input.cursor !== undefined && input.cursor !== null) {
            const value = record(input.cursor);
            if (typeof value.updatedAt !== "number" || typeof value.id !== "string") throw new NotesRefusal("invalid note cursor", 400);
            cursor = { updatedAt: value.updatedAt, id: value.id };
        }
        const options = { cursor, limit: input.limit as number | undefined };
        const result = typeof input.query === "string" && input.query.trim() !== ""
            ? store.search(input.query, options) : store.list(options);
        return { notes: result.notes, next_cursor: result.nextCursor } as unknown as JsonValue;
    });
    register("read", (payload) => {
        const note = store.read(stringField(record(payload), "id"));
        if (note === undefined) throw new NoteNotFoundError();
        return { rev: note.headRev, title: note.title, text: note.text };
    });
    register("head", (payload) => store.headState(stringField(record(payload), "id")));
    register("changes", (payload) => {
        const input = record(payload);
        if (typeof input.from !== "number") throw new NotesRefusal("invalid base revision", 400);
        return store.changes(stringField(input, "id"), input.from) as unknown as JsonValue;
    });
    register("save", (payload, context) => {
        const input = record(payload);
        if (typeof input.base_rev !== "number") throw new NotesRefusal("invalid base revision", 400);
        const conflictUpdates = input.conflict_updates === undefined ? undefined : parseConflictUpdates(input.conflict_updates);
        const author = saveAuthor(context);
        const editor = input.editor === undefined ? undefined : parseEditor(input.editor);
        const common = { id: stringField(input, "id"), baseRev: input.base_rev, author, conflictUpdates, editor };
        if ((input.text === undefined) === (input.change === undefined)) throw new NotesRefusal("expected text or change", 400);
        if (input.text !== undefined) {
            if (input.base !== undefined || input.in_flight !== undefined) throw new NotesRefusal("invalid save fields", 400);
            return store.save({ ...common, text: stringField(input, "text") }) as unknown as JsonValue;
        }
        const base = record(input.base);
        if (!Number.isSafeInteger(base.length) || (base.length as number) < 0 || typeof base.hash !== "string" || !/^[0-9a-f]{8}$/.test(base.hash)) {
            throw new NotesRefusal("invalid base fingerprint", 400);
        }
        let inFlight: { seq: number; change: ReturnType<typeof parseTextChange> } | undefined;
        if (input.in_flight !== undefined) {
            const flight = record(input.in_flight);
            const seq = positiveInteger(flight, "seq");
            if (!editor || seq >= editor.seq) throw new NotesRefusal("invalid in_flight", 400);
            inFlight = { seq, change: parseTextChange(flight.change) };
        }
        return store.save({ ...common, change: parseTextChange(input.change), base: { length: base.length as number, hash: base.hash }, inFlight }) as unknown as JsonValue;
    });
    register("create", (payload, context) => {
        const input = record(payload);
        const created = store.create({ title: stringField(input, "title"), text: stringField(input, "text"), author: saveAuthor(context) });
        return { id: created.id };
    });
    register("rename", (payload) => {
        const input = record(payload);
        if (store.rename(stringField(input, "id"), stringField(input, "title")) === undefined) throw new NoteNotFoundError();
        return {};
    });
    register("delete", (payload) => ({ deleted: store.delete(stringField(record(payload), "id")) }));
    register("resolve-link", (payload): JsonValue => {
        const target = stringField(record(payload), "target");
        if (target.length > MAX_NOTE_BYTES || Buffer.byteLength(target, "utf8") > MAX_NOTE_BYTES) {
            throw new NotesRefusal("Link target exceeds the 1 MiB note limit.", 400);
        }
        const parsed = parseWikiTarget(target);
        if (!parsed) return { status: "missing" };
        const result = store.resolveLink(parsed.title, parsed.blockId);
        if (result.status === "unresolved") return { status: result.reason };
        if (result.status === "deleted") {
            return { status: "deleted", id: result.note.id, title: result.note.title, block_id: result.blockId, rev: result.rev };
        }
        return {
            status: "resolved", id: result.note.id, title: result.note.title, rev: result.note.headRev,
            block_id: result.blockId, paragraph: result.line, text: result.paragraph,
        };
    });
    register("backlinks", (payload) => {
        const input = record(payload);
        if (input.limit !== undefined && typeof input.limit !== "number") throw new NotesRefusal("invalid limit", 400);
        const result = store.backlinks(stringField(input, "id"), {
            cursor: backlinkCursor(input.cursor), limit: input.limit as number | undefined,
        });
        return {
            backlinks: result.backlinks.map((link) => ({
                id: link.id, title: link.title, paragraph: link.paragraph, block_id: link.blockId,
                rev: link.rev, text: link.text, updated_at: link.updatedAt,
            })),
            next_cursor: result.nextCursor && {
                id: result.nextCursor.id, updated_at: result.nextCursor.updatedAt, paragraph: result.nextCursor.line,
            },
        };
    });
    register("broken-links", (payload) => {
        const input = record(payload);
        if (input.limit !== undefined && (!Number.isSafeInteger(input.limit) || (input.limit as number) < 1)) {
            throw new NotesRefusal("invalid limit", 400);
        }
        return store.brokenLinks(stringField(input, "id"), {
            after: brokenLinkCursor(input.after), limit: input.limit as number | undefined,
        }) as unknown as JsonValue;
    });
    register("block-id", (payload, context) => {
        const input = record(payload);
        if (!Number.isSafeInteger(input.base_rev) || (input.base_rev as number) < 1
            || !Number.isSafeInteger(input.paragraph) || (input.paragraph as number) < 0) {
            throw new NotesRefusal("invalid base revision or paragraph", 400);
        }
        try {
            const result = store.blockId({
                id: stringField(input, "id"), baseRev: input.base_rev as number, paragraph: input.paragraph as number, author: saveAuthor(context),
            });
            return { block_id: result.blockId, rev: result.rev, patch: result.patch } as unknown as JsonValue;
        } catch (error) {
            if (error instanceof ParagraphChangedError) return { error: error.code, current_text: error.currentText };
            throw error;
        }
    });
    register("restore-block", (payload, context) => {
        const input = record(payload);
        if (input.base_rev !== undefined && (!Number.isSafeInteger(input.base_rev) || (input.base_rev as number) < 1)) {
            throw new NotesRefusal("invalid base revision", 400);
        }
        return store.restoreBlock({
            id: stringField(input, "id"), blockId: stringField(input, "block_id"),
            baseRev: input.base_rev as number | undefined, author: saveAuthor(context),
        }) as unknown as JsonValue;
    });
    register("history", (payload) => {
        const input = record(payload);
        const id = stringField(input, "id");
        if (store.read(id) === undefined) throw new NoteNotFoundError();
        const result = store.history(id, {
            before: optionalPositiveInteger(input, "before"),
            limit: optionalPositiveInteger(input, "limit"),
        });
        return { revisions: result.revisions, next_before: result.nextBefore } as unknown as JsonValue;
    });
    register("revision", (payload) => {
        const input = record(payload);
        return { text: store.revision(stringField(input, "id"), positiveInteger(input, "rev")) };
    });
    register("restore", (payload, context) => {
        const input = record(payload);
        const result = store.restore({ id: stringField(input, "id"), rev: positiveInteger(input, "rev"), author: saveAuthor(context) });
        return { rev: result.rev };
    });
    register("conflicts", (payload) => {
        const input = record(payload);
        const state = stringField(input, "state");
        if (state !== "open" && state !== "resolved") throw new NotesRefusal("invalid state", 400);
        const result = store.conflicts(stringField(input, "id"), {
            state,
            before: optionalPositiveInteger(input, "before"),
            limit: optionalPositiveInteger(input, "limit"),
        });
        return { conflicts: result.conflicts, next_before: result.nextBefore } as unknown as JsonValue;
    });
    register("resolve", (payload, context): JsonValue => {
        const input = record(payload);
        const choice = stringField(input, "choice");
        if (choice !== "theirs" && choice !== "mine" && choice !== "suggested" && choice !== "edited") {
            throw new NotesRefusal("invalid choice", 400);
        }
        const text = choice === "edited" ? stringField(input, "text") : undefined;
        try {
            return store.resolve({ conflict: positiveInteger(input, "conflict"), choice, text, author: saveAuthor(context) });
        } catch (error) {
            if (error instanceof ConflictChangedError) {
                return { error: error.code, current_text: error.currentText };
            }
            if (error instanceof ConflictAlreadyResolvedError || error instanceof ConflictNotFoundError) {
                return { error: error.code };
            }
            if (error instanceof ConflictUnanchoredError) {
                return { error: error.code };
            }
            throw error;
        }
    });
    let cleanupScheduled = false;
    const scheduleCleanup = (): void => {
        if (stopped || cleanupScheduled) return;
        cleanupScheduled = true;
        timer = setTimeout(() => {
            try { images.cleanupStaging(); } catch (error) { console.error("Notes staging cleanup failed:", error); }
            try { images.cleanupOrphans(); } catch (error) { console.error("Notes image cleanup failed:", error); }
            try { images.cleanupResults(); } catch (error) { console.error("Notes result cleanup failed:", error); }
            purge();
        }, 0);
        timer.unref();
    };
    return {
        handle(name, payload, context) {
            try {
                const result = handlers.get(name)!(payload, context);
                if (result instanceof Promise) return result.catch((error: unknown) => handleRefusal(error, context)).finally(scheduleCleanup);
                scheduleCleanup();
                return result;
            } catch (error) {
                scheduleCleanup();
                return handleRefusal(error, context);
            }
        },
        dispose() {
            stopped = true;
            if (timer !== undefined) clearTimeout(timer);
            try { images.dispose(); } catch (error) { console.error("Notes result cleanup failed:", error); }
            store.close();
        },
    };
}

function handleRefusal(error: unknown, context: VeraExtensionRequestContext | undefined): JsonValue {
    if (!(error instanceof NotesRefusal)) throw error;
    const origin = context?.origin;
    if (origin?.kind === "extension-page" && origin.extensionId === "vera.notes" && origin.pageId === "notes") {
        return pageRefusal(error);
    }
    throw error;
}

function parseEditor(value: unknown): { id: string; seq: number } {
    const input = record(value);
    const id = stringField(input, "id");
    if (id.length === 0 || id.length > 256) throw new NotesRefusal("invalid editor id", 400);
    return { id, seq: positiveInteger(input, "seq") };
}

function parseTextChange(value: unknown): { from: number; to: number; insert: string } {
    const input = record(value);
    if (!Number.isSafeInteger(input.from) || !Number.isSafeInteger(input.to) || (input.from as number) < 0 || (input.to as number) < (input.from as number)) {
        throw new NotesRefusal("invalid text change", 400);
    }
    return { from: input.from as number, to: input.to as number, insert: stringField(input, "insert") };
}

function parseConflictUpdates(value: unknown) {
    if (!Array.isArray(value)) throw new NotesRefusal("invalid conflict_updates", 400);
    return validateConflictUpdates(value.map((item) => {
        const entry = record(item);
        return { id: entry.id, mine: entry.mine, foldIds: entry.fold_ids, deferMine: entry.defer_mine };
    }));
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
    if (value === null || typeof value !== "object" || Array.isArray(value)) throw new NotesRefusal("invalid request", 400);
    return value as Record<string, unknown>;
}

function backlinkCursor(value: unknown): { updatedAt: number; id: string; line: number } | undefined {
    if (value === undefined || value === null) return undefined;
    const input = record(value);
    if (!Number.isSafeInteger(input.updated_at) || !Number.isSafeInteger(input.paragraph)
        || (input.paragraph as number) < 0) throw new NotesRefusal("invalid backlink cursor", 400);
    return { updatedAt: input.updated_at as number, id: stringField(input, "id"), line: input.paragraph as number };
}

function brokenLinkCursor(value: unknown): { fromDoc: string; fromLine: number; ordinal: number } | undefined {
    if (value === undefined || value === null) return undefined;
    const input = record(value);
    if (!Number.isSafeInteger(input.fromLine) || (input.fromLine as number) < 0
        || !Number.isSafeInteger(input.ordinal) || (input.ordinal as number) < 0) {
        throw new NotesRefusal("invalid broken-link cursor", 400);
    }
    return { fromDoc: stringField(input, "fromDoc"), fromLine: input.fromLine as number, ordinal: input.ordinal as number };
}

function stringField(input: Record<string, unknown>, field: string): string {
    const value = input[field];
    if (typeof value !== "string") throw new NotesRefusal(`invalid ${field}`, 400);
    return value;
}

function positiveInteger(input: Record<string, unknown>, field: string): number {
    const value = input[field];
    if (typeof value !== "number" || !Number.isSafeInteger(value) || value <= 0) throw new NotesRefusal(`invalid ${field}`, 400);
    return value;
}

function optionalPositiveInteger(input: Record<string, unknown>, field: string): number | undefined {
    return input[field] === undefined || input[field] === null ? undefined : positiveInteger(input, field);
}
