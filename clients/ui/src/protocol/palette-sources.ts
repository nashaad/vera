import type { HostRequestFailure } from "./bridge.ts";

export type NotesSearchMethod = "keyword" | "semantic";

export interface NotesSearchRequest {
    readonly query: string;
    readonly offset: number;
    readonly method: NotesSearchMethod;
    readonly sort: string;
    readonly tag?: string;
}

export interface NotesSearchNote {
    readonly id: string;
    readonly title: string;
    readonly snippet: string;
    readonly path: string;
    readonly updatedAt: number;
}

export interface NotesSearchAnswer {
    readonly ok: true;
    readonly notes: readonly NotesSearchNote[];
    readonly nextOffset: number | undefined;
    // Semantic search answers this while notes are still being indexed.
    readonly indexing: boolean;
}

export type NotesSearchResult = NotesSearchAnswer | HostRequestFailure;

export interface NotesPreviewAnswer {
    readonly ok: true;
    readonly title: string;
    // At most the first 4000 characters.
    readonly text: string;
}

export type NotesPreviewResult = NotesPreviewAnswer | HostRequestFailure;

export interface NotesPinRequest {
    readonly title: string;
    readonly query: string;
    readonly method: NotesSearchMethod;
    readonly sort: string;
}

export type NotesPinResult = { readonly ok: true } | HostRequestFailure;

export interface ArtifactListing {
    readonly sessionId: string;
    readonly name: string;
    readonly title: string;
    readonly updatedAt: number;
    readonly openComments: number;
}

export type ArtifactListResult = { readonly ok: true; readonly artifacts: readonly ArtifactListing[] } | HostRequestFailure;

export interface ScheduleListing {
    readonly id: string;
    readonly cron: string;
    readonly timezone: string;
    // The session the schedule wakes.
    readonly address: string;
    readonly nextRunAt: string;
    readonly enabled: boolean;
}

export type ScheduleListResult = { readonly ok: true; readonly schedules: readonly ScheduleListing[] } | HostRequestFailure;
