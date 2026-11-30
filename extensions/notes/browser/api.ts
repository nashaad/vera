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
            conflict_updates: updates?.map(update => ({ id: update.id, mine: update.mine, fold_ids: update.foldIds })),
        });
    }

    conflicts(id: string, state: "open" | "resolved" = "open"): Promise<ConflictPage> {
        return this.request("conflicts", { id, state, limit: 50 });
    }

    resolve(conflict: number, choice: ConflictChoice, text?: string): Promise<ResolveConflictResult> {
        return this.request("resolve", { conflict, choice, text });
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
            if (response.status === 409) {
                const currentText = result !== null && typeof result === "object" && "current_text" in result
                    && typeof result.current_text === "string" ? result.current_text : undefined;
                throw new NotesApiError(message, typeof error === "string" ? error : undefined, currentText);
            }
            throw new Error(message);
        }
        return result as T;
    }
}
