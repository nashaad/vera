import { join } from "node:path";
import { validateConflictUpdates } from "./conflict-updates.ts";
import type { NotesRequestName } from "./request-names.ts";
import { ImageHost } from "./image-host.ts";
import type { VeraExtensionRequestContext } from "../../src/sdk/extensions.ts";
import { isExtensionId } from "../../src/extensions/extension-id.ts";
import { ConflictAlreadyResolvedError, ConflictChangedError, ConflictNotFoundError, ConflictUnanchoredError, NoteNotFoundError, NotesStore, ParagraphChangedError } from "./store.ts";
import type { JsonValue } from "../../src/sdk/hooks.ts";
import type { NoteCursor } from "./types.ts";
import { parseWikiTarget } from "./link-target.ts";
import { NotesRefusal } from "./store/refusal.ts";
import { pageRefusal } from "./page-refusal.ts";
import { SEARCH_LIMIT_MESSAGE, searchWords } from "./search-query.ts";
import { MAX_NOTE_BYTES } from "./limits.ts";
import { readSection } from "./core/parse.ts";

const PURGE_INTERVAL_MS = 60 * 60 * 1000;
const PAGE_MAX_LINES = 2_000;
const PAGE_MAX_BYTES = 256 * 1024;
const MAX_SUGGEST_QUERY_BYTES = 256;

export type NotesRequestContext = Omit<VeraExtensionRequestContext, "origin"> & Partial<Pick<VeraExtensionRequestContext, "origin">>;
type NotesRequestHandler = (payload: JsonValue, context: NotesRequestContext) => JsonValue | Promise<JsonValue>;

export interface NotesRuntime {
    handle(name: NotesRequestName, payload: JsonValue, context: NotesRequestContext): JsonValue | Promise<JsonValue>;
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
    const handlers = new Map<NotesRequestName, NotesRequestHandler>();
    const register = (name: NotesRequestName, handler: NotesRequestHandler): void => { handlers.set(name, handler); };
    register("image-lookup", (payload) => images.lookup(payload) as JsonValue);
    register("image-upload", (payload) => images.upload(payload) as JsonValue);
    register("export-meta", (payload) => images.meta(payload) as JsonValue);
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
    register("read-page", (payload) => {
        const input = record(payload);
        const note = store.read(stringField(input, "id"));
        if (note === undefined) throw new NoteNotFoundError();
        let text = note.text;
        if (input.heading !== undefined) {
            const section = readSection(text, stringField(input, "heading"));
            if (section === undefined) throw new NotesRefusal("heading not found", 404);
            text = section;
        }
        const offset = optionalPositiveInteger(input, "offset") ?? 1;
        const limit = Math.min(optionalPositiveInteger(input, "limit") ?? PAGE_MAX_LINES, PAGE_MAX_LINES);
        return { rev: note.headRev, title: note.title, ...readPage(text, offset, limit) };
    });
    register("find", (payload) => {
        const input = record(payload);
        const limit = optionalPositiveInteger(input, "limit");
        const page = store.find(stringField(input, "query"), { limit });
        return { notes: page.notes, next_cursor: page.nextCursor } as unknown as JsonValue;
    });
    register("patch", (payload, context) => {
        const input = record(payload);
        if (!Number.isSafeInteger(input.base_rev) || (input.base_rev as number) < 1) {
            throw new NotesRefusal("invalid base revision", 400);
        }
        if (!Array.isArray(input.ops)) throw new NotesRefusal("invalid ops", 400);
        const id = stringField(input, "id");
        const note = store.read(id);
        if (note === undefined) throw new NoteNotFoundError();
        const result = store.patch({
            id, baseRev: input.base_rev as number,
            ops: input.ops as never, author: saveAuthor(context),
        });
        return (result.ok ? { ...result, title: note.title } : result) as unknown as JsonValue;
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
        return store.save({
            id: stringField(input, "id"), baseRev: input.base_rev, text: stringField(input, "text"),
            author: saveAuthor(context), conflictUpdates,
        }) as unknown as JsonValue;
    });
    register("create", (payload, context) => {
        const input = record(payload);
        const created = store.create({ title: stringField(input, "title"), text: stringField(input, "text"), author: saveAuthor(context) });
        return { id: created.id };
    });
    register("rename", (payload, context) => {
        const author = saveAuthor(context);
        const input = record(payload);
        if (store.rename(stringField(input, "id"), stringField(input, "title"), Date.now(), author) === undefined) throw new NoteNotFoundError();
        return {};
    });
    register("delete", (payload, context) => {
        saveAuthor(context);
        return { deleted: store.delete(stringField(record(payload), "id")) };
    });
    register("trash", (payload, context) => {
        saveAuthor(context);
        const input = record(payload);
        const kind = stringField(input, "kind") === "folder" ? "folder" : "note";
        return { notes: store.trash(kind, stringField(input, "id"), join(profile, ".trash")) };
    });
    register("resolve-link", (payload): JsonValue => {
        const target = stringField(record(payload), "target");
        if (target.length > MAX_NOTE_BYTES || Buffer.byteLength(target, "utf8") > MAX_NOTE_BYTES) {
            throw new NotesRefusal("Link target exceeds the 1 MiB note limit.", 400);
        }
        const parsed = parseWikiTarget(target);
        if (!parsed) return { status: "missing" };
        const result = store.resolveLink(parsed.title, parsed.blockId);
        if (result.status === "unresolved" && result.reason === "ambiguous") {
            return { status: "ambiguous", ...store.titleMatches(parsed.title, MAX_LINK_CANDIDATES) };
        }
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
                rev: link.rev, text: link.text, updated_at: link.updatedAt, links: link.links,
            })),
            next_cursor: result.nextCursor && {
                id: result.nextCursor.id, updated_at: result.nextCursor.updatedAt, paragraph: result.nextCursor.line,
            },
            total: result.total,
        };
    });
    register("suggest-titles", (payload): JsonValue => {
        const query = stringField(record(payload), "query");
        // An over-long query cannot be a title prefix worth matching, so the editor gets an empty list.
        if (Buffer.byteLength(query, "utf8") > MAX_SUGGEST_QUERY_BYTES) return { notes: [] };
        return { notes: store.suggestTitles(query).map(note => ({ id: note.id, title: note.title })) };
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
            try { images.cleanupOrphans(); } catch (error) { console.error("Notes image cleanup failed:", error); }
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
            try { images.dispose(); } catch (error) { console.error("Notes snapshot cleanup failed:", error); }
            store.close();
        },
    };
}

function handleRefusal(error: unknown, context: NotesRequestContext | undefined): JsonValue {
    if (!(error instanceof NotesRefusal)) throw error;
    const origin = context?.origin;
    if (origin?.kind === "extension-page" && origin.extensionId === "vera.notes" && origin.pageId === "notes") {
        return pageRefusal(error);
    }
    throw error;
}

function parseConflictUpdates(value: unknown) {
    if (!Array.isArray(value)) throw new NotesRefusal("invalid conflict_updates", 400);
    return validateConflictUpdates(value.map((item) => {
        const entry = record(item);
        return { id: entry.id, mine: entry.mine, foldIds: entry.fold_ids, deferMine: entry.defer_mine };
    }));
}

function saveAuthor(context: NotesRequestContext | undefined): string {
    const origin = context?.origin;
    if (origin?.kind === "host" && context?.caller === undefined) return "host";
    if (origin?.kind === "extension-page" && origin.extensionId === "vera.notes" && origin.pageId === "notes") {
        return "person";
    }
    if (origin?.kind === "host-extension" && typeof context?.caller === "string"
        && context.caller.startsWith("agent:")) {
        return context.caller;
    }
    if ((origin?.kind === "host-extension" || origin?.kind === "annex-page-server")
        && typeof context?.caller === "string" && isExtensionId(context.caller)) {
        return `editor:${context.caller}`;
    }
    throw new Error("Notes save requires an identified origin");
}

function record(value: unknown): Record<string, unknown> {
    if (value === null || typeof value !== "object" || Array.isArray(value)) throw new NotesRefusal("invalid request", 400);
    return value as Record<string, unknown>;
}

const MAX_LINK_CANDIDATES = 10;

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

interface ReadPage {
    readonly text: string;
    readonly total_lines: number;
    readonly next_offset: number | null;
    readonly truncated_lines: readonly { readonly index: number; readonly bytes: number }[];
}

function readPage(text: string, offset: number, limit: number): ReadPage {
    const parts: string[] = [];
    const truncated: { index: number; bytes: number }[] = [];
    let position = 0;
    let total = 0;
    let bytes = 0;
    let included = 0;
    let next: number | null = null;
    while (position < text.length) {
        const newline = text.indexOf("\n", position);
        const end = newline < 0 ? text.length : newline + 1;
        total++;
        if (total >= offset && next === null) {
            if (included === limit) {
                next = total;
            } else {
                const line = text.slice(position, end);
                const size = Buffer.byteLength(line, "utf8");
                if (size > PAGE_MAX_BYTES && bytes === 0) {
                    parts.push(utf8Prefix(line, PAGE_MAX_BYTES));
                    truncated.push({ index: total, bytes: size });
                    next = total + 1;
                    included++;
                } else if (bytes + size > PAGE_MAX_BYTES) {
                    next = total;
                } else {
                    parts.push(line);
                    bytes += size;
                    included++;
                }
            }
        }
        position = end;
    }
    return {
        text: parts.join(""),
        total_lines: total,
        next_offset: next !== null && next <= total ? next : null,
        truncated_lines: truncated,
    };
}

function utf8Prefix(text: string, limit: number): string {
    const bytes = Buffer.from(text, "utf8");
    let end = Math.min(limit, bytes.length);
    while (end > 0 && end < bytes.length && (bytes[end]! & 0xc0) === 0x80) end--;
    return bytes.subarray(0, end).toString("utf8");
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
