import type {
    AgentReadyResponse,
    AgentStartFailedResponse,
    StartProjectCoordinatorRequest,
} from "./protocol.ts";

interface ProjectSummary {
    readonly id: string;
    readonly title: string;
    readonly folder: string;
}

export interface ProjectCoordinatorServices {
    forProject(projectId: string): Promise<ProjectSummary | null>;
    coordinatorCount(projectId: string): Promise<number>;
    createAgent(options: {
        readonly workspace: string;
        readonly agentName: "coordinator";
        readonly title: string;
    }): Promise<{ readonly id: string; readonly workspace: string }>;
    addSession(projectId: string, sessionId: string): Promise<void>;
    closeAgent?(sessionId: string): Promise<unknown>;
}

export async function startProjectCoordinator(
    request: StartProjectCoordinatorRequest,
    services: ProjectCoordinatorServices,
): Promise<AgentReadyResponse | AgentStartFailedResponse> {
    let project: ProjectSummary | null;
    try {
        project = await services.forProject(request.project_id);
    } catch {
        project = null;
    }
    if (project === null) {
        return {
            type: "agent_start_failed",
            operation: "create",
            reason: `No project ${request.project_id}.`,
        };
    }

    let title = project.title;
    try {
        const count = await services.coordinatorCount(project.id);
        if (count > 0) title = `${project.title} ${count + 1}`;
    } catch {
        title = project.title;
    }

    let created: { readonly id: string; readonly workspace: string };
    try {
        created = await services.createAgent({
            workspace: request.workspace,
            agentName: "coordinator",
            title,
        });
    } catch (error) {
        const message = error instanceof Error ? error.message : "";
        return {
            type: "agent_start_failed",
            operation: "create",
            reason: message.startsWith("Session workspace is unavailable:")
                ? message
                : "The coordinator could not be started.",
        };
    }

    try {
        await services.addSession(request.project_id, created.id);
    } catch {
        await services.closeAgent?.(created.id).catch(() => undefined);
        return {
            type: "agent_start_failed",
            operation: "create",
            reason: "The coordinator could not be started.",
        };
    }

    return {
        type: "agent_ready",
        agent_id: created.id,
        workspace: created.workspace,
    };
}
