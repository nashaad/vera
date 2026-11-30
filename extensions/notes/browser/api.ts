import type { ConflictChoice, NoteConflict, NoteConflictUpdate, NoteCursor, NoteDocument, NoteLiveChanges, NoteRevision, NoteSummary, ResolveConflictResult, SaveNoteResult } from "../types.ts";

export class NotesApiError extends Error {
    constructor(message: string, readonly code?: string, readonly currentText?: string) {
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

    list(query: string, cursor: NoteCursor | null): Promise<NoteListing> {
        return this.request("list", { query, cursor, limit: 50 });
    }

    read(id: string): Promise<NoteContent> {
        return this.request("read", { id });
    }

    create(): Promise<NoteDocument> {
        return this.request("create", { title: "Untitled note", text: "" });
    }

    rename(id: string, title: string): Promise<NoteDocument> {
        return this.request("rename", { id, title });
    }

    save(id: string, baseRev: number, text: string, updates?: readonly NoteConflictUpdate[]): Promise<SaveNoteResult> {
        return this.request("save", {
            id, base_rev: baseRev, text,
            conflict_updates: updates?.map(update => ({ id: update.id, mine: update.mine, fold_ids: update.foldIds, defer_mine: update.deferMine })),
        });
    }

    conflicts(id: string, state: "open" | "resolved" = "open"): Promise<ConflictPage> {
        return this.request("conflicts", { id, state, limit: 50 });
    }

    resolve(conflict: number, choice: ConflictChoice, text?: string): Promise<ResolveConflictResult> {
        return this.request("resolve", { conflict, choice, text });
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

    head(id: string): Promise<{ rev: number }> {
        return this.request("head", { id });
    }

    changes(id: string, from: number): Promise<NoteLiveChanges> {
        return this.request("changes", { id, from });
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

    private async request<T>(name: string, body: object): Promise<T> {
        const response = await fetch(`${this.prefix}${name}`, {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify(body),
        });
        const result: unknown = await response.json().catch(() => undefined);
        if (!response.ok) {
            const error = result !== null && typeof result === "object" && "error" in result ? result.error : undefined;
            const message = typeof error === "string" && error ? error : `Notes request failed (${response.status}).`;
            if (response.status === 409 || response.status === 404) {
                const currentText = result !== null && typeof result === "object" && "current_text" in result
                    && typeof result.current_text === "string" ? result.current_text : undefined;
                throw new NotesApiError(message, typeof error === "string" ? error : undefined, currentText);
            }
            throw new Error(message);
        }
        return result as T;
    }
}
