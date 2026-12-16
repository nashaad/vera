import type { MergeIdChanges } from "./core/merge3.ts";
import type { PatchOperation, PatchResult, PatchSuccess } from "./core/patch.ts";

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

export interface DiscoveryNote extends NoteSummary {
    readonly snippet: string;
    readonly folder: string | null;
    path?: string;
    pinned?: boolean;
}

export interface NoteDocument extends NoteSummary {
    readonly text: string;
}

export interface NoteCreateResult {
    readonly id: string;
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

export interface NoteConflictUpdate {
    readonly id: number;
    readonly mine: string;
    readonly foldIds?: readonly number[];
    readonly deferMine?: boolean;
}

export interface SaveNoteInput {
    readonly id: string;
    readonly baseRev: number;
    readonly text: string;
    readonly author: string;
    readonly conflictUpdates?: readonly NoteConflictUpdate[];
    readonly now?: number;
}

export interface PatchNoteInput {
    readonly id: string;
    readonly baseRev: number;
    readonly ops: readonly PatchOperation[];
    readonly author: string;
    readonly now?: number;
}

export type PatchNoteResult =
    | Exclude<PatchResult, { ok: true }>
    | (Omit<PatchSuccess, "broken_links"> & {
        readonly rev: number;
        readonly broken_links: readonly BrokenNoteLink[];
        readonly broken_links_total: number;
    });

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

export interface NoteMark {
    readonly start: number;
    readonly end: number;
    readonly author: string;
    readonly rev: number;
}

export interface NoteLiveRevision {
    readonly author: string;
    readonly rev: number;
}

export interface NoteLiveCommon {
    readonly rev: number;
    readonly revisions: readonly NoteLiveRevision[];
    readonly marks: readonly NoteMark[];
}

export interface NoteLivePatch extends NoteLiveCommon {
    readonly patch: readonly NoteTextChange[];
}

export interface NoteLiveText extends NoteLiveCommon {
    readonly text: string;
}

export type NoteLiveChanges = NoteLivePatch | NoteLiveText;

export interface NoteConflict {
    readonly id: number;
    readonly doc: string;
    readonly rev: number;
    readonly at?: number | null;
    readonly blockId?: string | null;
    readonly kept: string;
    readonly base: string;
    readonly mine: string;
    readonly suggested: string | null;
    readonly author: string;
    readonly keptAuthor?: string | null;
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
    readonly links: number;
}

export interface BacklinkPage {
    readonly backlinks: readonly Backlink[];
    readonly next_cursor: BacklinkCursor | null;
    readonly total: number | null;
}

export type ResolvedLink =
    | { readonly status: "resolved"; readonly id: string; readonly title: string; readonly rev: number; readonly block_id: string | null; readonly paragraph: number | null; readonly text: string }
    | { readonly status: "deleted"; readonly id: string; readonly title: string; readonly block_id: string; readonly rev: number | null }
    | { readonly status: "missing" }
    | { readonly status: "ambiguous"; readonly notes: readonly LinkCandidate[]; readonly more: boolean };

export interface LinkCandidate {
    readonly id: string;
    readonly title: string;
    readonly folder: string;
}

export interface TitleSuggestion {
    readonly id: string;
    readonly title: string;
}

export type ConflictChoice = "theirs" | "mine" | "suggested" | "edited";

export interface ConflictPageOptions {
    readonly state: "open" | "resolved";
    readonly before?: number;
    readonly limit?: number;
}

export interface ConflictPage {
    readonly conflicts: readonly NoteConflict[];
    readonly nextBefore: number | null;
}

export interface ResolveConflictInput {
    readonly conflict: number;
    readonly choice: ConflictChoice;
    readonly text?: string;
    readonly author: string;
    readonly now?: number;
}

export type ResolveConflictResult = { readonly rev: number } | Record<string, never>;

export interface SaveNoteResult {
    readonly rev: number;
    readonly merged: boolean;
    readonly rejected_conflict_updates?: readonly number[];
    readonly patch: readonly NoteTextChange[] | null;
    readonly conflicts: readonly NoteConflict[];
    readonly ids: MergeIdChanges;
    readonly broken_links: readonly BrokenNoteLink[];
    readonly broken_links_total: number;
}

export interface RestoreNoteResult {
    readonly rev: number;
}
