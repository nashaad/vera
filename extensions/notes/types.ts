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
