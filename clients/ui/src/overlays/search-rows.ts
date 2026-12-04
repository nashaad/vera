import type { ArcProjectSummary, ArcTaskSummary } from "../../../../packages/arc/src/types.ts";
import type { ArtifactListing, NotesSearchNote, ScheduleListing } from "../protocol/palette-sources.ts";
import { rankItems, type RankedItem } from "./palette.ts";
import { artifactItems, noteRows, projectItems, scheduleItems, taskRows } from "./search-items.ts";
import { ALL_OTHERS, type SearchKind } from "./search-kinds.ts";

export interface LoadedSources {
    readonly notes: readonly NotesSearchNote[];
    readonly artifacts: readonly ArtifactListing[];
    readonly schedules: readonly ScheduleListing[];
    readonly tasks: readonly ArcTaskSummary[];
    readonly projects: readonly ArcProjectSummary[];
    // Session ids to names, for artifacts and schedules.
    readonly sessionNames: ReadonlyMap<string, string>;
}

const LIST_LIMIT = 200;

// Rows for one source tab. Notes and Arc tasks come back already matched; the rest are filtered here.
export function sourceRows(kind: Exclude<SearchKind, "all" | "actions" | "sessions">, sources: LoadedSources, query: string, now: number): readonly RankedItem[] {
    switch (kind) {
        case "notes": return noteRows(sources.notes, now);
        case "tasks": return taskRows(sources.tasks, now);
        case "artifacts": return rankItems(artifactItems(sources.artifacts, sources.sessionNames, now), query, LIST_LIMIT);
        case "scheduled": return rankItems(scheduleItems(sources.schedules, sources.sessionNames), query, LIST_LIMIT);
        case "projects": return rankItems(projectItems(sources.projects, now), query, LIST_LIMIT);
    }
}

// The All tab's middle: a few of each source, in tab order, between sessions and actions.
export function mixedRows(sources: LoadedSources, query: string, now: number, shown: ReadonlySet<SearchKind>): readonly RankedItem[] {
    const kinds = (["notes", "artifacts", "scheduled", "tasks", "projects"] as const).filter((kind) => shown.has(kind));
    return kinds.flatMap((kind) => sourceRows(kind, sources, query, now).slice(0, ALL_OTHERS));
}

