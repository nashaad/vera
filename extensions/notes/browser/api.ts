import type { BrokenLinkCursor, BrokenLinkPage, NoteCursor, NoteDocument, NoteLiveChanges, NoteRevision, NoteSummary, NoteTextChange, SaveNoteResult } from "../types.ts";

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
    | { readonly status: "resolved"; readonly id: string; readonly title: string; readonly paragraph: number | null; readonly text: string }
    | { readonly status: "deleted"; readonly id: string; readonly title: string; readonly block_id: string; readonly rev: number }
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
    readonly text: string;
    readonly updated_at: number;
}

export interface BacklinkPage {
    readonly backlinks: readonly Backlink[];
    readonly next_cursor: BacklinkCursor | null;
}

export class NotesRequestError extends Error {
    constructor(readonly code: string, readonly currentText?: string) {
        super(code === "paragraph_changed" ? "The paragraph changed. Review the current text and try again." : code);
        this.name = "NotesRequestError";
    }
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

    save(id: string, baseRev: number, text: string): Promise<SaveNoteResult> {
        return this.request("save", { id, base_rev: baseRev, text });
    }

    resolveLink(target: string): Promise<LinkResolution> {
        return this.request("resolve-link", { target });
    }

    backlinks(id: string, cursor: BacklinkCursor | null): Promise<BacklinkPage> {
        return this.request("backlinks", { id, cursor, limit: 50 });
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
            const currentText = result !== null && typeof result === "object" && "current_text" in result && typeof result.current_text === "string"
                ? result.current_text : undefined;
            throw new NotesRequestError(typeof error === "string" && error ? error : `Notes request failed (${response.status}).`, currentText);
        }
        return result as T;
    }
}
