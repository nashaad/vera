import type { JsonValue } from "../../sdk/json.ts";

export type ExtensionRequester = (name: string, payload: JsonValue) => Promise<JsonValue>;

export interface SessionProject {
    readonly projectId: string;
    readonly title: string;
    readonly role: "coordinator" | "thread";
}

export interface ProjectThreadReport {
    readonly status: string;
    readonly summary: string;
    readonly reportedAt: number;
}

export interface ProjectMembership {
    readonly id: string;
    readonly title: string;
    readonly coordinators: readonly string[];
    readonly threads: readonly string[];
    readonly threadAddedAt?: Readonly<Record<string, number>>;
    readonly threadReports?: Readonly<Record<string, ProjectThreadReport>>;
}

export type ProjectMembershipLookup =
    | { readonly status: "found"; readonly project: ProjectMembership }
    | { readonly status: "missing" }
    | { readonly status: "malformed" };

export class ProjectMembershipReader {
    readonly request: ExtensionRequester;

    constructor(request: ExtensionRequester) {
        this.request = request;
    }

    async forSession(sessionId: string): Promise<SessionProject | undefined> {
        const value = await this.request("for-session", { session_id: sessionId });
        const project = record(value).project;
        if (project === undefined || project === null) return undefined;
        const fields = record(project);
        if (typeof fields.id !== "string" || typeof fields.title !== "string") return undefined;
        if (fields.role !== "coordinator" && fields.role !== "thread") return undefined;
        return { projectId: fields.id, title: fields.title, role: fields.role };
    }

    async project(projectId: string): Promise<ProjectMembershipLookup> {
        let value: JsonValue;
        try {
            value = await this.request("get", { id: projectId });
        } catch (error) {
            if (isMissingProject(error)) return { status: "missing" };
            throw error;
        }
        const fields = record(value);
        if (typeof fields.id !== "string" || !Array.isArray(fields.sessions)) return { status: "malformed" };
        const coordinators: string[] = [];
        const threads: string[] = [];
        const threadAddedAt: Record<string, number> = {};
        const threadReports: Record<string, ProjectThreadReport> = {};
        for (const entry of fields.sessions) {
            const session = record(entry);
            if (typeof session.id !== "string") continue;
            if (session.role === "coordinator") coordinators.push(session.id);
            else if (session.role === "thread") {
                threads.push(session.id);
                if (typeof session.added_at === "number") threadAddedAt[session.id] = session.added_at;
                if (typeof session.status === "string"
                    && typeof session.summary === "string"
                    && typeof session.reported_at === "number") {
                    threadReports[session.id] = {
                        status: session.status,
                        summary: session.summary,
                        reportedAt: session.reported_at,
                    };
                }
            }
        }
        return {
            status: "found",
            project: {
                id: fields.id,
                title: typeof fields.title === "string" ? fields.title : "",
                coordinators,
                threads,
                threadAddedAt,
                ...(Object.keys(threadReports).length === 0 ? {} : { threadReports }),
            },
        };
    }
}

function isMissingProject(error: unknown): boolean {
    if (typeof error !== "object" || error === null) return false;
    const refusal = error as { readonly name?: unknown; readonly status?: unknown };
    return refusal.name === "ProjectRefusal" && refusal.status === 404;
}

function record(value: unknown): Record<string, unknown> {
    return typeof value === "object" && value !== null && !Array.isArray(value)
        ? value as Record<string, unknown>
        : {};
}
