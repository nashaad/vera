import type { SessionSearchHit } from "../protocol/bridge.ts";
import { rowFolderName } from "../protocol/sessionGroups.ts";
import { relativeTime, type SessionRow } from "../protocol/sessions.ts";
import type { SearchRow } from "../pages/search.ts";
import { rankItems, type PaletteItem, type RankedItem } from "./palette.ts";

export type SearchKind = "all" | "actions" | "sessions" | "notes" | "artifacts" | "scheduled" | "tasks" | "projects";

// Which tabs this window can offer: All behind its flag, Notes and Artifacts when the page server lists their pages, Arc when it is ready.
export interface SearchAvailability {
    readonly all: boolean;
    readonly notes: boolean;
    readonly artifacts: boolean;
    readonly arc: boolean;
}

export interface SearchTab {
    readonly kind: SearchKind;
    readonly label: string;
}

const TABS: readonly SearchTab[] = [
    { kind: "all", label: "All" },
    { kind: "actions", label: "Actions" },
    { kind: "sessions", label: "Sessions" },
    { kind: "notes", label: "Notes" },
    { kind: "artifacts", label: "Artifacts" },
    { kind: "scheduled", label: "Scheduled" },
    { kind: "tasks", label: "Arc tasks" },
    { kind: "projects", label: "Arc projects" },
];

export const NEEDS_ATTENTION = "Needs attention";
export const ACTIVE = "Active";
export const RECENTS = "Recents";
export const ACTIONS = "Actions";
export const SESSIONS = "Sessions";
export const NOTES = "Notes";
export const ARTIFACTS = "Artifacts";
export const SCHEDULED = "Scheduled";
export const TASKS = "Arc tasks";
export const PROJECTS = "Arc projects";

// How many rows each group shows on the All tab before a query narrows it.
export const ALL_RECENTS = 5;
export const ALL_ACTIONS = 5;
export const ALL_OTHERS = 5;
export const SESSION_RECENTS = 30;

export function searchTabs(available: SearchAvailability): readonly SearchTab[] {
    return TABS.filter((tab) => {
        if (tab.kind === "all") return available.all;
        if (tab.kind === "notes") return available.notes;
        if (tab.kind === "artifacts") return available.artifacts;
        if (tab.kind === "tasks" || tab.kind === "projects") return available.arc;
        return true;
    });
}

// A tab a page may ask for by name. All is not one: it sits behind a developer flag.
export function searchKindOf(name: string): SearchKind | undefined {
    const tab = TABS.find((entry) => entry.kind === name);
    return tab === undefined || tab.kind === "all" ? undefined : tab.kind;
}

export function stepTab(tabs: readonly SearchTab[], kind: SearchKind, step: 1 | -1): SearchKind {
    const at = Math.max(0, tabs.findIndex((tab) => tab.kind === kind));
    return tabs[(at + step + tabs.length) % tabs.length]!.kind;
}

function sessionItem(row: SessionRow, group: string, now: number): PaletteItem {
    const folder = rowFolderName(row);
    const status = row.status === "working" || row.status === "waiting" ? row.status : undefined;
    return { id: row.id, label: row.name, group, detail: folder, age: relativeTime(row.updatedAt, now), keys: [], status, fields: [row.name, folder] };
}

// Top-level sessions only: waiting ones first, then working ones, then the most recently updated.
export function sessionGroups(rows: readonly SessionRow[], now: number, recents: number): readonly RankedItem[] {
    const top = rows.filter((row) => row.parentId === undefined);
    const waiting = top.filter((row) => row.status === "waiting").map((row) => sessionItem(row, NEEDS_ATTENTION, now));
    const working = top.filter((row) => row.status === "working").map((row) => sessionItem(row, ACTIVE, now));
    const rest = top
        .filter((row) => row.status !== "waiting" && row.status !== "working")
        .sort((left, right) => (right.updatedAt ?? 0) - (left.updatedAt ?? 0))
        .slice(0, recents)
        .map((row) => sessionItem(row, RECENTS, now));
    return [...waiting, ...working, ...rest].map((item) => ({ item, indices: [] }));
}

function firstSnippet(hits: readonly SessionSearchHit[]): string | undefined {
    const snippet = hits[0]?.snippet;
    return snippet === undefined || snippet.length === 0 ? undefined : snippet;
}

export function sessionMatches(rows: readonly SearchRow[], statuses: ReadonlyMap<string, string>, now: number): readonly RankedItem[] {
    return rows.map((row) => {
        const status = statuses.get(row.agentId);
        const folder = row.chat ? "Chat" : row.workspace.split("/").filter(Boolean).pop() ?? "";
        const snippet = firstSnippet(row.hits);
        const item: PaletteItem = {
            id: row.agentId,
            label: row.title,
            group: SESSIONS,
            detail: folder,
            age: relativeTime(row.updatedAt, now),
            keys: [],
            status: status === "working" || status === "waiting" ? status : undefined,
            fields: [row.title],
            ...(snippet === undefined ? {} : { snippet }),
        };
        return { item, indices: [] };
    });
}

export function actionRows(commands: readonly PaletteItem[], query: string, limit: number): readonly RankedItem[] {
    return rankItems(commands, query, limit).map((entry) => ({ ...entry, item: { ...entry.item, group: ACTIONS } }));
}
