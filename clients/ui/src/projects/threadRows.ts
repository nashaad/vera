import type { WorkRowFacts } from "../protocol/client.ts";
import type { ProjectSessionRef, ProjectSummary } from "../protocol/projects.ts";
import type { SessionRow, SessionStatus } from "../protocol/sessions.ts";
import type { WorkDetails } from "../state/useWorkDetails.ts";

export const PROJECT_THREAD_PAGE = 25;

export interface ProjectThread {
    readonly ref: ProjectSessionRef;
    readonly name: string;
    readonly status: SessionStatus;
    readonly updatedAt: number | undefined;
    readonly live: boolean;
}

export function shortProjectSessionId(id: string): string {
    return id.length <= 8 ? id : id.slice(0, 8);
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

export function projectThread(ref: ProjectSessionRef, rows: ReadonlyMap<string, SessionRow>): ProjectThread {
    const row = rows.get(ref.id);
    return {
        ref,
        name: row?.name !== undefined && row.name !== "" ? row.name : shortProjectSessionId(ref.id),
        status: row?.status ?? "idle",
        updatedAt: row?.updatedAt,
        live: row?.live ?? false,
    };
}

// Any waiting session makes the project wait; otherwise any working session makes it work.
export function projectStatus(project: ProjectSummary, rows: ReadonlyMap<string, SessionRow>): SessionStatus {
    const statuses = (project.sessions ?? []).map((session) => rows.get(session.id)?.status ?? "idle");
    if (statuses.includes("waiting")) return "waiting";
    if (statuses.includes("working")) return "working";
    return "idle";
}

export function newestProjectId(projects: readonly ProjectSummary[]): string | undefined {
    let newest: ProjectSummary | undefined;
    for (const project of projects) {
        if (newest === undefined || project.updated_at > newest.updated_at) newest = project;
    }
    return newest?.id;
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
