import type { ArcProjectSummary, ArcTaskSummary } from "../../../../packages/arc/src/types.ts";
import type { ArtifactListing, NotesSearchNote, ScheduleListing } from "../protocol/palette-sources.ts";
import { relativeTime } from "../protocol/sessions.ts";
import type { PaletteItem, RankedItem } from "./palette.ts";
import { ARTIFACTS, NOTES, PROJECTS, SCHEDULED, TASKS } from "./search-kinds.ts";

// Ids carry their kind, so the All tab can hold every kind in one list.
export type SearchTarget =
    | { readonly kind: "note"; readonly id: string }
    | { readonly kind: "artifact"; readonly sessionId: string; readonly name: string }
    | { readonly kind: "schedule"; readonly address: string }
    | { readonly kind: "task"; readonly id: string }
    | { readonly kind: "project"; readonly key: number };

const MARKS = /[⟦⟧]/g;

// The search marks each match in the snippet; the marks come off for plain text.
export function plainSnippet(note: NotesSearchNote): string {
    return note.snippet.replace(MARKS, "").trim();
}

export function itemId(target: SearchTarget): string {
    switch (target.kind) {
        case "note": return `note:${target.id}`;
        case "artifact": return `artifact:${target.sessionId}/${target.name}`;
        case "schedule": return `schedule:${target.address}`;
        case "task": return `task:${target.id}`;
        case "project": return `project:${target.key}`;
    }
}

export function noteRows(notes: readonly NotesSearchNote[], now: number): readonly RankedItem[] {
    return notes.map((note) => {
        const snippet = plainSnippet(note);
        const item: PaletteItem = {
            id: itemId({ kind: "note", id: note.id }),
            label: note.title || "Untitled note",
            group: NOTES,
            detail: note.path,
            age: relativeTime(note.updatedAt, now),
            keys: [],
            status: undefined,
            fields: [note.title],
            ...(snippet.length === 0 ? {} : { snippet }),
        };
        return { item, indices: [] };
    });
}

export function artifactItems(artifacts: readonly ArtifactListing[], sessionNames: ReadonlyMap<string, string>, now: number): readonly PaletteItem[] {
    return artifacts.map((artifact) => {
        const session = sessionNames.get(artifact.sessionId) ?? "";
        const comments = artifact.openComments === 1 ? "1 open comment" : artifact.openComments > 1 ? `${artifact.openComments} open comments` : "";
        return {
            id: itemId({ kind: "artifact", sessionId: artifact.sessionId, name: artifact.name }),
            label: artifact.title,
            group: ARTIFACTS,
            detail: session,
            age: relativeTime(artifact.updatedAt, now),
            keys: [],
            status: undefined,
            fields: [artifact.title, artifact.name, session],
            ...(comments.length === 0 ? {} : { snippet: comments }),
        };
    });
}

function nextRun(at: string): string {
    const time = Date.parse(at);
    if (!Number.isFinite(time)) return "";
    return new Date(time).toLocaleString(undefined, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
}

// The schedule's id is the label; the session it wakes, its cron and its next run sit under it.
export function scheduleItems(schedules: readonly ScheduleListing[], sessionNames: ReadonlyMap<string, string>): readonly PaletteItem[] {
    return schedules.map((schedule) => {
        const session = sessionNames.get(schedule.address) ?? schedule.address;
        const next = nextRun(schedule.nextRunAt);
        const when = schedule.enabled ? (next.length === 0 ? "" : `next ${next}`) : "paused";
        return {
            id: itemId({ kind: "schedule", address: schedule.address }) + `#${schedule.id}`,
            label: schedule.id,
            group: SCHEDULED,
            detail: session,
            age: schedule.enabled ? "" : "Paused",
            keys: [],
            status: undefined,
            fields: [schedule.id, session, schedule.cron],
            snippet: [schedule.cron, schedule.timezone, when].filter((part) => part.length > 0).join(" · "),
        };
    });
}

export function taskRows(tasks: readonly ArcTaskSummary[], now: number): readonly RankedItem[] {
    return tasks.map((task) => {
        const updated = Date.parse(task.updatedAt);
        const item: PaletteItem = {
            id: itemId({ kind: "task", id: task.id }),
            label: task.title,
            group: TASKS,
            detail: [task.shortId, task.projectName ?? ""].filter((part) => part.length > 0).join(" · "),
            age: Number.isFinite(updated) ? relativeTime(updated, now) : "",
            keys: [],
            status: undefined,
            fields: [task.title, task.shortId],
            snippet: task.status,
        };
        return { item, indices: [] };
    });
}

export function projectItems(projects: readonly ArcProjectSummary[], now: number): readonly PaletteItem[] {
    return projects.map((project) => {
        const updated = Date.parse(project.updatedAt);
        const brief = project.brief.split("\n")[0]?.trim() ?? "";
        return {
            id: itemId({ kind: "project", key: project.key }),
            label: project.name,
            group: PROJECTS,
            detail: project.status,
            age: Number.isFinite(updated) ? relativeTime(updated, now) : "",
            keys: [],
            status: undefined,
            fields: [project.name, project.place, brief],
            ...(brief.length === 0 ? {} : { snippet: brief }),
        };
    });
}

// Reads back what an item id names. Schedule ids end in #<schedule id>, which the target does not need.
export function targetOf(id: string): SearchTarget | undefined {
    const at = id.indexOf(":");
    if (at < 0) return undefined;
    const kind = id.slice(0, at);
    const rest = id.slice(at + 1);
    if (kind === "note") return { kind, id: rest };
    if (kind === "task") return { kind, id: rest };
    if (kind === "project") {
        const key = Number(rest);
        return Number.isSafeInteger(key) ? { kind, key } : undefined;
    }
    if (kind === "schedule") {
        const hash = rest.lastIndexOf("#");
        return { kind, address: hash < 0 ? rest : rest.slice(0, hash) };
    }
    if (kind === "artifact") {
        const slash = rest.lastIndexOf("/");
        return slash < 0 ? undefined : { kind, sessionId: rest.slice(0, slash), name: rest.slice(slash + 1) };
    }
    return undefined;
}

export function regroup(entries: readonly RankedItem[], group: string): readonly RankedItem[] {
    return entries.map((entry) => ({ ...entry, item: { ...entry.item, group } }));
}
