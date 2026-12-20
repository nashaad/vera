import type { DiscoveryLayout } from "../discovery-layout-values.ts";
import type { Backlink, BacklinkCursor, BacklinkPage, BrokenLinkCursor, BrokenLinkPage, ConflictChoice, DiscoveryNote, NoteConflict, NoteConflictUpdate, NoteCreateResult, NoteCursor, NoteLiveChanges, NoteRevision, NoteSummary, NoteTextChange, ResolveConflictResult, ResolvedLink, SaveNoteResult, TitleSuggestion } from "../types.ts";
// The note editor frame posts this channel to the Notes page when Full width changes.
export const NOTE_WIDTH_CHANNEL = "vera-notes-width-v1";
// The note editor frame posts this channel after a tag is added or removed, so the Tags tab refreshes.
export const NOTE_TAGS_CHANNEL = "vera-notes-tags-v1";

// The note editor frame asks the Notes page to open a link target. The page answers reveals
// through the new frame's URL, so the frame never posts back on this channel.
export const NOTE_LINK_CHANNEL = "vera-notes-link-v1";
export const LINK_BLOCK_PATTERN = /^[A-Za-z0-9-]{1,64}$/;
export const LINK_HEADING_MAX_LENGTH = 300;

export interface NoteLinkOpen {
    readonly channel: typeof NOTE_LINK_CHANNEL;
    readonly kind: "open";
    readonly id: string;
    readonly newTab: boolean;
    readonly reveal: NoteReveal;
}

export interface NoteLinkReveal {
    readonly channel: typeof NOTE_LINK_CHANNEL;
    readonly kind: "reveal";
    readonly reveal: NoteReveal;
}

export interface NoteReveal {
    readonly block: string | null;
    readonly heading: string | null;
}

// Keeps only the block and heading forms a wiki link can carry, so a URL or message cannot inject anything else.
export function checkReveal(block: unknown, heading: unknown): NoteReveal | null {
    const validBlock = typeof block === "string" && LINK_BLOCK_PATTERN.test(block) ? block : null;
    const validHeading = typeof heading === "string" && heading.length > 0 && heading.length <= LINK_HEADING_MAX_LENGTH ? heading : null;
    if (validBlock === null && validHeading === null) return null;
    return { block: validBlock, heading: validHeading };
}

export const NOTE_SHORTCUT_CHANNEL = "vera-notes-shortcut-v1";
export const OFFLINE_MESSAGE = "Offline. Changes are kept here and saved when Vera is back.";

export class NotesOfflineError extends Error {
    constructor() {
        super(OFFLINE_MESSAGE);
        this.name = "NotesOfflineError";
    }
}

export class NotesApiError extends Error {
    constructor(message: string, readonly code?: string, readonly currentText?: string, readonly status?: number) {
        super(message);
        this.name = "NotesApiError";
    }
}

export interface ConflictPage {
    readonly conflicts: readonly NoteConflict[];
    readonly next_before: number | null;
}

export interface HistoryPage {
    readonly revisions: readonly NoteRevision[];
    readonly next_before: number | null;
}

export interface NoteListing {
    readonly notes: readonly NoteSummary[];
    readonly next_cursor: NoteCursor | null;
}

export interface NoteContent {
    readonly rev: number;
    readonly title: string;
    readonly text: string;
}

function wireUpdates(updates?: readonly NoteConflictUpdate[]) {
    return updates?.map(update => ({ id: update.id, mine: update.mine, fold_ids: update.foldIds, defer_mine: update.deferMine }));
}

export class NotesRequestError extends Error {
    constructor(readonly code: string, readonly currentText?: string) {
        super(code === "paragraph_changed" ? "The paragraph changed. Review the current text and try again." : code);
        this.name = "NotesRequestError";
    }
}

export interface EditorIdentity {
    readonly extensionId: string;
    readonly pageId: string;
}

export interface EditorPage extends EditorIdentity {
    readonly title: string;
}

function identity(value: unknown): EditorIdentity | null {
    if (value === null) return null;
    if (typeof value !== "object" || value === null || !("extensionId" in value) || !("pageId" in value)
        || typeof value.extensionId !== "string" || !value.extensionId || typeof value.pageId !== "string" || !value.pageId) {
        throw new Error("Invalid editor identity.");
    }
    return { extensionId: value.extensionId, pageId: value.pageId };
}

export class NotesApi {
    constructor(private readonly prefix: string) {}

    library<T>(action: string, options: object = {}, keepalive = false): Promise<T> {
        return this.request("library", {...options, action}, keepalive);
    }

    noteTags(id: string): Promise<readonly string[]> {
        return this.library("noteTags", { id });
    }

    addTag(id: string, tag: string): Promise<Record<string, never>> {
        return this.library("tag", { id, tag });
    }

    removeTag(id: string, tag: string): Promise<Record<string, never>> {
        return this.library("untag", { id, tag });
    }

    discover(query: string, offset: number, options: object): Promise<{notes: DiscoveryNote[]; nextOffset: number | null; sort: string}> {
        return this.request("discover", {query, offset, ...options});
    }

    list(query: string, cursor: NoteCursor | null): Promise<NoteListing> {
        return this.request("list", { query, cursor, limit: 50 });
    }

    read(id: string, liveUpdate = false): Promise<NoteContent> {
        return this.request("read", { id }, false, undefined, liveUpdate);
    }

    async notesView(): Promise<"tree" | "split" | undefined> {
        const response = await fetch(`${this.prefix}view-preference`);
        const view = response.ok ? (await response.json() as { view?: unknown }).view : undefined;
        return view === "tree" || view === "split" ? view : undefined;
    }

    async setNotesView(view: "tree" | "split"): Promise<void> {
        const response = await fetch(`${this.prefix}view-preference`, { method: "POST", body: JSON.stringify({ view }) });
        if (!response.ok) throw new Error("could not save the Notes view");
    }

    async noteWidthFull(): Promise<boolean> {
        const response = await fetch(`${this.prefix}note-width`);
        if (!response.ok) return false;
        return (await response.json() as { fullWidth?: unknown }).fullWidth === true;
    }

    async setNoteWidthFull(fullWidth: boolean): Promise<void> {
        const response = await fetch(`${this.prefix}note-width`, { method: "POST", body: JSON.stringify({ fullWidth }) });
        if (!response.ok) throw new Error("could not save the note width");
    }

    async discoveryLayout(): Promise<DiscoveryLayout> {
        const response = await fetch(`${this.prefix}discovery-layout`);
        if (!response.ok) throw new Error("could not read the Discovery layout");
        return await response.json() as DiscoveryLayout;
    }

    // keepalive lets a save started on pagehide finish after the page has gone.
    async setDiscoveryLayout(layout: DiscoveryLayout, keepalive = false): Promise<void> {
        const response = await fetch(`${this.prefix}discovery-layout`, { method: "POST", body: JSON.stringify(layout), keepalive });
        if (!response.ok) throw new Error("could not save the Discovery layout");
    }

    create(title = "Untitled note", text = ""): Promise<NoteCreateResult> {
        return this.request("create", { title, text }, true);
    }

    trash(kind: "note" | "folder", id: string): Promise<{ notes: string[] }> {
        return this.request("trash", { kind, id });
    }

    delete(id: string): Promise<{ deleted: boolean }> {
        return this.request("delete", { id });
    }

    rename(id: string, title: string, keepalive = false): Promise<Record<string, never>> {
        return this.request("rename", { id, title }, keepalive);
    }

    save(id: string, baseRev: number, text: string, updates?: readonly NoteConflictUpdate[], signal?: AbortSignal): Promise<SaveNoteResult> {
        return this.request("save", {
            id, base_rev: baseRev, text,
            conflict_updates: wireUpdates(updates),
        }, true, signal, true);
    }

    conflicts(id: string, state: "open" | "resolved" = "open", before?: number): Promise<ConflictPage> {
        return this.request("conflicts", { id, state, before, limit: 50 });
    }

    resolve(conflict: number, choice: ConflictChoice, text?: string): Promise<ResolveConflictResult> {
        return this.request("resolve", { conflict, choice, text });
    }

    brokenLinks(id: string, after: BrokenLinkCursor | null, limit = 50): Promise<BrokenLinkPage> {
        return this.request("broken-links", { id, after, limit });
    }

    restoreBlock(id: string, blockId: string, baseRev?: number): Promise<{ rev: number; patch: readonly NoteTextChange[] | null }> {
        return this.request("restore-block", { id, block_id: blockId, base_rev: baseRev });
    }

    blockId(id: string, baseRev: number, paragraph: number): Promise<{ block_id: string; rev: number; patch: readonly NoteTextChange[] | null }> {
        return this.request("block-id", { id, base_rev: baseRev, paragraph });
    }

    imageUrl(id: string, path: string, version: number): string {
        return `${this.prefix}image?${new URLSearchParams({ doc: id, path, version: String(version) })}`;
    }

    async uploadImage(id: string, image: Blob): Promise<{ path: string }> {
        const response = await fetch(`${this.prefix}image-upload?${new URLSearchParams({ doc: id })}`, { method: "POST", body: image });
        return await this.check(response, "image-upload") as { path: string };
    }

    editorUrl(id: string, reveal: NoteReveal | null = null): string {
        const params = new URLSearchParams({ note: id });
        if (reveal?.block) params.set("block", reveal.block);
        if (reveal?.heading) params.set("heading", reveal.heading);
        return `${this.prefix}editor?${params}`;
    }

    resolveLink(target: string): Promise<ResolvedLink> {
        return this.request("resolve-link", { target });
    }

    suggestTitles(query: string): Promise<{ notes: readonly TitleSuggestion[] }> {
        return this.request("suggest-titles", { query });
    }

    backlinks(id: string, cursor: BacklinkCursor | null = null, limit = 20): Promise<BacklinkPage> {
        return this.request("backlinks", { id, cursor, limit });
    }

    async editors(): Promise<readonly EditorPage[]> {
        const pages: EditorPage[] = [];
        let offset = 0;
        while (pages.length < 200) {
            const response = await fetch(`${this.prefix}editors?offset=${offset}&limit=100`);
            if (!response.ok) throw new Error("Could not list editors.");
            const value: unknown = await response.json();
            if (typeof value !== "object" || value === null || !("pages" in value) || !Array.isArray(value.pages)
                || value.pages.length > 100 || !("nextOffset" in value)) throw new Error("Invalid editor list.");
            for (const item of value.pages) {
                const id = identity(item);
                if (id === null || typeof item.title !== "string" || !item.title) throw new Error("Invalid editor list.");
                if (pages.length >= 200) throw new Error("Too many editors.");
                pages.push({ ...id, title: item.title });
            }
            if (value.nextOffset === null) return pages;
            if (!Number.isSafeInteger(value.nextOffset) || (value.nextOffset as number) <= offset
                || value.nextOffset !== offset + value.pages.length || pages.length >= 200) throw new Error("Invalid or oversized editor list.");
            offset = value.nextOffset as number;
        }
        throw new Error("Too many editors.");
    }

    async editorDefault(): Promise<EditorIdentity | null> {
        const response = await fetch(`${this.prefix}editor-default`);
        if (!response.ok) throw new Error("Could not read the default editor.");
        const value: unknown = await response.json();
        if (typeof value !== "object" || value === null || !("editor" in value)) throw new Error("Invalid default editor.");
        return identity(value.editor);
    }

    async setEditorDefault(editor: EditorIdentity | null): Promise<void> {
        const response = await fetch(`${this.prefix}editor-default`, {
            method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(editor),
        });
        if (!response.ok) throw new Error("Could not save the default editor.");
        const value: unknown = await response.json();
        if (typeof value !== "object" || value === null || !("editor" in value)) throw new Error("Invalid default editor.");
        const saved = identity(value.editor);
        if (saved?.extensionId !== editor?.extensionId || saved?.pageId !== editor?.pageId) throw new Error("Default editor was not saved.");
    }

    head(id: string, signal?: AbortSignal): Promise<{ rev: number; title: string; image_version: number; conflict_version: string }> {
        return this.request("head", { id }, false, signal, true);
    }

    changes(id: string, from: number): Promise<NoteLiveChanges> {
        return this.request("changes", { id, from }, false, undefined, true);
    }

    history(id: string, before?: number): Promise<HistoryPage> {
        return this.request("history", before === undefined ? { id, limit: 50 } : { id, before, limit: 50 });
    }

    revision(id: string, rev: number): Promise<{ readonly text: string }> {
        return this.request("revision", { id, rev });
    }

    restore(id: string, rev: number): Promise<{ readonly rev: number }> {
        return this.request("restore", { id, rev });
    }

    private async request<T>(name: string, body: object, keepalive = false, signal?: AbortSignal, liveOrSave = false): Promise<T> {
        const serialized = JSON.stringify(body);
        const fits = !keepalive || new TextEncoder().encode(serialized).byteLength <= 64 * 1024;
        const init: RequestInit = {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: serialized,
            signal,
        };
        let response: Response;
        try {
            try {
                response = await fetch(`${this.prefix}${name}`, keepalive && fits ? { ...init, keepalive: true } : init);
            } catch (error) {
                if (signal?.aborted || !keepalive || !fits || !(error instanceof TypeError)) throw error;
                console.warn("Notes keepalive request failed; sending an ordinary request.");
                response = await fetch(`${this.prefix}${name}`, init);
            }
        } catch (error) {
            const url = `${this.prefix}${name}`;
            const location = (globalThis as { location?: { href: string; origin: string } }).location;
            const sameOrigin = location === undefined
                ? !/^(?:[a-z][a-z\d+.-]*:)?\/\//i.test(url)
                : new URL(url, location.href).origin === location.origin;
            if (liveOrSave && !signal?.aborted && sameOrigin && error instanceof TypeError) throw new NotesOfflineError();
            throw error;
        }
        return await this.check(response, name) as T;
    }

    private async check(response: Response, name?: string): Promise<unknown> {
        const result: unknown = await response.json().catch(() => undefined);
        if (!response.ok) {
            const error = result !== null && typeof result === "object" && "error" in result ? result.error : undefined;
            const message = typeof error === "string" && error ? error : `Notes request failed (${response.status}).`;
            const currentText = result !== null && typeof result === "object" && "current_text" in result
                && typeof result.current_text === "string" ? result.current_text : undefined;
            if ((name === "block-id" || name === "restore-block") && error === "paragraph_changed") {
                throw new NotesRequestError(message, currentText);
            }
            if (response.status === 409 || response.status === 404) throw new NotesApiError(message, typeof error === "string" ? error : undefined, currentText, response.status);
            throw new NotesRequestError(message, currentText);
        }
        return result;
    }
}
