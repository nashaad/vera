import type { MergeIdChanges } from "./core/merge3.ts";

export interface NoteSummary {
    readonly id: string;
    readonly title: string;
    readonly kind: "markdown";
    readonly headRev: number;
    readonly bytes: number;
    readonly createdAt: number;
    readonly updatedAt: number;
    readonly deletedAt: number | null;
}

export interface NoteDocument extends NoteSummary {
    readonly text: string;
}

export interface NoteRevision {
    readonly doc: string;
    readonly rev: number;
    readonly baseRev: number;
    readonly author: string;
    readonly kind: "create" | "save" | "merge" | "patch" | "restore";
    readonly createdAt: number;
}

export interface NoteCursor {
    readonly updatedAt: number;
    readonly id: string;
}

export interface NotePageOptions {
    readonly cursor?: NoteCursor;
    readonly limit?: number;
}

export interface NotePage<T extends NoteSummary> {
    readonly notes: readonly T[];
    readonly nextCursor: NoteCursor | null;
}

export interface NoteSearchHit extends NoteSummary {
    readonly snippet: string;
}

export interface RevisionPage {
    readonly revisions: readonly NoteRevision[];
    readonly nextBefore: number | null;
}

export interface CreateNoteInput {
    readonly title: string;
    readonly text: string;
    readonly author: string;
    readonly now?: number;
}

export interface SaveNoteInput {
    readonly id: string;
    readonly baseRev: number;
    readonly text: string;
    readonly author: string;
    readonly now?: number;
}

export interface RestoreNoteInput {
    readonly id: string;
    readonly rev: number;
    readonly author: string;
    readonly now?: number;
}

export interface NoteTextChange {
    readonly from: number;
    readonly to: number;
    readonly insert: string;
}

export interface NoteConflict {
    readonly id: number;
    readonly doc: string;
    readonly rev: number;
    readonly kept: string;
    readonly base: string;
    readonly mine: string;
    readonly suggested: string | null;
    readonly author: string;
    readonly state: "open" | "theirs" | "mine" | "suggested" | "edited";
    readonly createdAt: number;
}

export interface BrokenNoteLink {
    readonly fromDoc: string;
    readonly fromId: string | null;
    readonly toDoc: string;
    readonly toId: string;
}

export interface BrokenLinkCursor {
    readonly fromDoc: string;
    readonly fromLine: number;
    readonly ordinal: number;
}

export interface BrokenLinkPage {
    readonly broken_links: readonly BrokenNoteLink[];
    readonly next_cursor: BrokenLinkCursor | null;
}

export interface SaveNoteResult {
    readonly rev: number;
    readonly merged: boolean;
    readonly patch: readonly NoteTextChange[] | null;
    readonly conflicts: readonly NoteConflict[];
    readonly ids: MergeIdChanges;
    readonly broken_links: readonly BrokenNoteLink[];
    readonly broken_links_total: number;
}

export interface RestoreNoteResult {
    readonly rev: number;
}
