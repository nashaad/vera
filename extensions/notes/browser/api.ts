import type { BrokenLinkCursor, BrokenLinkPage, ConflictChoice, DiscoveryNote, NoteConflict, NoteConflictUpdate, NoteCreateResult, NoteCursor, NoteLiveChanges, NoteRevision, NoteSummary, NoteTextChange, ResolveConflictResult, SaveNoteResult } from "../types.ts";
import type { ImportFiles } from "./import-files.ts";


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

export type LinkResolution =
    | { readonly status: "resolved"; readonly id: string; readonly title: string; readonly rev: number; readonly block_id: string | null; readonly paragraph: number | null; readonly text: string }
    | { readonly status: "deleted"; readonly id: string; readonly title: string; readonly block_id: string; readonly rev: number | null }
    | { readonly status: "missing" }
    | { readonly status: "ambiguous" };

export interface BacklinkCursor {
    readonly updated_at: number;
    readonly id: string;
    readonly paragraph: number;
}

export interface Backlink {
    readonly id: string;
    readonly title: string;
    readonly paragraph: number;
    readonly block_id: string | null;
    readonly rev: number;
    readonly text: string;
    readonly updated_at: number;
}

export interface BacklinkPage {
    readonly backlinks: readonly Backlink[];
    readonly next_cursor: BacklinkCursor | null;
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

export interface UploadResult {
    readonly note: { readonly id: string };
    readonly result?: SaveNoteResult;
    readonly warnings?: readonly string[];
}

export interface SaveEditor {
    readonly id: string;
    readonly seq: number;
}

export interface LeavingSave {
    readonly base: { readonly length: number; readonly hash: string };
    readonly change: NoteTextChange;
    readonly inFlight?: { readonly seq: number; readonly change: NoteTextChange };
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

    library<T>(action: string, options: object = {}): Promise<T> {
        return this.request("library",{...options,action});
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

    create(): Promise<NoteCreateResult> {
        return this.request("create", { title: "Untitled note", text: "" });
    }

    rename(id: string, title: string, keepalive = false): Promise<Record<string, never>> {
        return this.request("rename", { id, title }, keepalive);
    }

    save(id: string, baseRev: number, text: string, updates?: readonly NoteConflictUpdate[], editor?: SaveEditor, signal?: AbortSignal): Promise<SaveNoteResult> {
        return this.request("save", {
            id, base_rev: baseRev, text, editor,
            conflict_updates: wireUpdates(updates),
        }, true, signal, true);
    }

    saveLeaving(id: string, baseRev: number, leaving: LeavingSave, updates: readonly NoteConflictUpdate[], editor: SaveEditor, signal?: AbortSignal): Promise<SaveNoteResult> {
        return this.request("save", {
            id, base_rev: baseRev, base: leaving.base, change: leaving.change,
            in_flight: leaving.inFlight, editor, conflict_updates: wireUpdates(updates),
        }, true, signal, true);
    }

    conflicts(id: string, state: "open" | "resolved" = "open", before?: number): Promise<ConflictPage> {
        return this.request("conflicts", { id, state, before, limit: 50 });
    }

    resolve(conflict: number, choice: ConflictChoice, text?: string): Promise<ResolveConflictResult> {
        return this.request("resolve", { conflict, choice, text });
    }

    resolveLink(target: string, signal?: AbortSignal): Promise<LinkResolution> {
        return this.request("resolve-link", { target }, false, signal);
    }

    backlinks(id: string, cursor: BacklinkCursor | null, signal?: AbortSignal): Promise<BacklinkPage> {
        return this.request("backlinks", { id, cursor, limit: 50 }, false, signal);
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

    editorUrl(id: string): string {
        return `${this.prefix}editor?${new URLSearchParams({ note: id })}`;
    }

    exportUrl(id: string): string {
        return `${this.prefix}export?${new URLSearchParams({ doc: id })}`;
    }

    async checkExport(id: string): Promise<void> {
        const response = await fetch(`${this.exportUrl(id)}&check=1`);
        await this.check(response);
    }

    async upload(files: ImportFiles, target?: { readonly doc: string; readonly baseRev: number }): Promise<UploadResult> {
        const started = await this.request<{ uploadId: string }>("upload-start", {
            ...target,
            name: files.name,
            sourcePath: files.sourcePath,
            textSize: files.textSize,
            images: files.images.map(({ path, file }) => ({ path, name: file.name, size: file.size })),
        });
        let finished = false;
        try {
            for (const { path, file } of files.images) {
                const query = new URLSearchParams({ upload: started.uploadId, path });
                const response = await fetch(`${this.prefix}upload-image?${query}`, {
                    method: "POST",
                    headers: { "content-type": "application/octet-stream" },
                    body: file,
                });
                await this.check(response);
            }
            const result = await this.request<UploadResult>("upload-finish", { uploadId: started.uploadId, text: files.text });
            finished = true;
            return result;
        } finally {
            if (!finished) await this.request("upload-abort", { uploadId: started.uploadId }).catch(() => {});
        }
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
        if (keepalive && !fits && "change" in body) console.warn("Notes save exceeds the 64 KiB keepalive limit; sending an ordinary request.");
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
