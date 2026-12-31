import type { WorkRowFacts } from "../protocol/client.ts";
import type { ProjectSessionRef, ProjectSummary } from "../protocol/projects.ts";
import type { SessionRow, SessionStatus } from "../protocol/sessions.ts";
import type { WorkDetails } from "../state/useWorkDetails.ts";
import type { ThreadGroupId } from "./thread-group-id.ts";
import { shortSessionId } from "../../../../src/session-id.ts";

export type { ThreadGroupId };

// A thread report is stored on the project record; until one is written the session state stands in.
export type ThreadReportStatus = "working" | "needs_you" | "ready_for_review" | "done";

export interface ThreadReport {
    readonly status: ThreadReportStatus;
    readonly summary?: string;
}

export type ThreadChipState = "running" | "needs_you" | "ready_for_review" | "done" | "idle";

export interface ThreadGroup {
    readonly id: ThreadGroupId;
    readonly title: string;
    readonly threads: readonly ProjectThread[];
}

export interface ProjectThread {
    readonly ref: ProjectSessionRef;
    readonly name: string;
    readonly status: SessionStatus;
    readonly updatedAt: number | undefined;
    readonly live: boolean;
    readonly report?: ThreadReport;
}

export const THREAD_GROUPS: readonly { readonly id: ThreadGroupId; readonly title: string }[] = [
    { id: "working", title: "Working" },
    { id: "waiting", title: "Waiting on you" },
    { id: "review", title: "Ready for review" },
    { id: "idle", title: "Idle" },
];

export function shortProjectSessionId(id: string): string {
    return shortSessionId(id);
}

// A row read by id through get_work_rows, for a session older than the loaded session page.
export function sessionRowFromWorkRow(id: string, facts: WorkRowFacts): SessionRow {
    return {
        id,
        name: facts.name !== undefined && facts.name.trim() !== "" ? facts.name.trim() : shortProjectSessionId(id),
        workspace: facts.workspace ?? "",
        status: facts.status ?? "idle",
        ...(facts.updated_at === undefined ? {} : { updatedAt: facts.updated_at }),
        live: facts.live === true,
        chat: facts.chat === true,
    };
}

export interface ProjectRowLookup {
    get(id: string): SessionRow | undefined;
}

// The session row plus any one-shot name read for a session outside the loaded sidebar rows.
export function projectRowFor(id: string, rows: ProjectRowLookup, details: WorkDetails | undefined): SessionRow | undefined {
    const row = rows.get(id);
    if (row !== undefined) return row;
    const facts = details?.[id];
    return facts === undefined ? undefined : sessionRowFromWorkRow(id, facts);
}

export function projectCoordinator(project: ProjectSummary): ProjectSessionRef | undefined {
    return project.sessions?.find((session) => session.role === "coordinator");
}

// Coordinator session ids of the loaded and pinned projects.
export function projectCoordinatorIds(state: { readonly projects: readonly ProjectSummary[]; readonly pinnedProjects: ReadonlyMap<string, ProjectSummary | null> }): ReadonlySet<string> {
    const ids = new Set<string>();
    for (const project of [...state.projects, ...state.pinnedProjects.values()]) {
        if (project === null) continue;
        for (const session of project.sessions ?? []) {
            if (session.role === "coordinator") ids.add(session.id);
        }
    }
    return ids;
}

export function projectThreads(project: ProjectSummary): readonly ProjectSessionRef[] {
    return project.sessions?.filter((session) => session.role === "thread") ?? [];
}

// The sessions a project row lists: its first coordinator and its threads. A later coordinator has no row.
export function projectSessionIds(projects: readonly ProjectSummary[]): ReadonlySet<string> {
    const ids = new Set<string>();
    for (const project of projects) {
        const coordinator = projectCoordinator(project);
        if (coordinator !== undefined) ids.add(coordinator.id);
        for (const thread of projectThreads(project)) ids.add(thread.id);
    }
    return ids;
}

export function projectThread(ref: ProjectSessionRef, rows: ReadonlyMap<string, SessionRow>, report?: ThreadReport): ProjectThread {
    const row = rows.get(ref.id);
    return {
        ref,
        name: row?.name !== undefined && row.name !== "" ? row.name : shortProjectSessionId(ref.id),
        status: row?.status ?? "idle",
        updatedAt: row?.updatedAt,
        live: row?.live ?? false,
        ...(report === undefined ? {} : { report }),
    };
}

// The name the project thread list shows: the loaded session row, then a one-shot read for a row
// outside the loaded page. Undefined when neither source has a name.
export function threadTitleLookup(
    rows: readonly SessionRow[],
    details: WorkDetails,
): (threadId: string) => string | undefined {
    const names = new Map<string, string>();
    for (const row of rows) {
        if (row.name !== "") names.set(row.id, row.name);
    }
    return (threadId) => {
        const loaded = names.get(threadId);
        if (loaded !== undefined) return loaded;
        const read = details[threadId]?.name?.trim();
        return read === undefined || read === "" ? undefined : read;
    };
}

// Trap: a running session outranks the last report here; threadGroupId ranks the report first.
export function threadChipStateFor(status: SessionStatus | undefined, report: ThreadReportStatus | undefined): ThreadChipState {
    if (status === "working") return "running";
    switch (report) {
        case "working": return "running";
        case "needs_you": return "needs_you";
        case "ready_for_review": return "ready_for_review";
        case "done": return "done";
        case undefined: break;
    }
    return status === "waiting" ? "needs_you" : "idle";
}

// Changes when a listed thread or a chip's own thread row changes state or time, so one report read follows it.
// A chip's id is included even when the project summary has not listed that thread yet.
export function threadReportRevision(
    project: ProjectSummary | undefined,
    chipIds: readonly string[],
    row: (id: string) => SessionRow | undefined,
): string {
    if (project === undefined) return "";
    const ids = new Set(projectThreads(project).map((thread) => thread.id));
    for (const id of chipIds) ids.add(id);
    return [...ids].map((id) => {
        const entry = row(id);
        return `${id}:${entry?.status ?? "none"}:${entry?.updatedAt ?? 0}`;
    }).join("|");
}

// Trap: the report outranks the session here; threadChipStateFor ranks a running session first.
function sessionGroup(status: SessionStatus | undefined, report: ThreadReportStatus | undefined): ThreadGroupId {
    switch (report) {
        case "working": return "working";
        case "needs_you": return "waiting";
        case "ready_for_review": return "review";
        case "done": return "idle";
        case undefined: break;
    }
    if (status === "working") return "working";
    if (status === "waiting") return "waiting";
    return "idle";
}

export function threadGroupId(thread: ProjectThread): ThreadGroupId {
    return sessionGroup(thread.status, thread.report?.status);
}

// Groups stay in a fixed order so rows do not jump between renders as states change.
export function groupProjectThreads(threads: readonly ProjectThread[]): readonly ThreadGroup[] {
    return THREAD_GROUPS.map((group) => ({
        ...group,
        threads: threads.filter((thread) => threadGroupId(thread) === group.id),
    }));
}

type ThreadReports = ReadonlyMap<string, { readonly status: ThreadReportStatus }>;

// Sessions group as in the Threads panel. Any waiting one makes the project wait; otherwise any
// working one makes it work. `reports` are this project's, when its record is loaded.
export function projectStatus(project: ProjectSummary, rows: ProjectRowLookup, reports?: ThreadReports): SessionStatus {
    const groups = (project.sessions ?? []).map((session) =>
        sessionGroup(rows.get(session.id)?.status, reports?.get(session.id)?.status));
    if (groups.includes("waiting")) return "waiting";
    if (groups.includes("working")) return "working";
    return "idle";
}

export function anyProjectWaiting(
    projects: readonly ProjectSummary[],
    rows: readonly SessionRow[],
    record?: { readonly projectId: string | undefined; readonly reports?: ThreadReports },
): boolean {
    const byId = new Map(rows.map((row) => [row.id, row] as const));
    return projects.some((project) => {
        const reports = record?.projectId === project.id ? record.reports : undefined;
        return projectStatus(project, byId, reports) === "waiting";
    });
}

export function mergeProjectSummaries(current: readonly ProjectSummary[], next: readonly ProjectSummary[]): readonly ProjectSummary[] {
    const seen = new Set(current.map((project) => project.id));
    const merged = [...current];
    for (const project of next) {
        if (seen.has(project.id)) continue;
        seen.add(project.id);
        merged.push(project);
    }
    return merged;
}
