import type { JsonValue } from "../../sdk/json.ts";

export type ExtensionRequester = (name: string, payload: JsonValue) => Promise<JsonValue>;

export interface SessionProject {
    readonly projectId: string;
    readonly title: string;
    readonly role: "coordinator" | "thread";
}

export interface ProjectMembership {
    readonly id: string;
    readonly title: string;
    readonly coordinators: readonly string[];
    readonly threads: readonly string[];
}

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

    async project(projectId: string): Promise<ProjectMembership | undefined> {
        const value = await this.request("get", { id: projectId });
        const fields = record(value);
        if (typeof fields.id !== "string" || !Array.isArray(fields.sessions)) return undefined;
        const coordinators: string[] = [];
        const threads: string[] = [];
        for (const entry of fields.sessions) {
            const session = record(entry);
            if (typeof session.id !== "string") continue;
            if (session.role === "coordinator") coordinators.push(session.id);
            else if (session.role === "thread") threads.push(session.id);
        }
        return {
            id: fields.id,
            title: typeof fields.title === "string" ? fields.title : "",
            coordinators,
            threads,
        };
    }
}

function record(value: unknown): Record<string, unknown> {
    return typeof value === "object" && value !== null && !Array.isArray(value)
        ? value as Record<string, unknown>
        : {};
}
