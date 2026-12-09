import { mkdirSync } from "node:fs";

import type { PermissionGrant, PermissionGrantProposal } from "../engine/permission-grants.ts";
import { canonicalPermissionPath } from "../engine/workspace-scope.ts";
import type {
    AgentReadyResponse,
    AgentStartFailedResponse,
    StartProjectCoordinatorRequest,
} from "./protocol.ts";

interface ProjectSummary {
    readonly id: string;
    readonly title: string;
    readonly folders: readonly string[];
    readonly files: string;
}

export interface ProjectCoordinatorServices {
    forProject(projectId: string): Promise<ProjectSummary | null>;
    coordinatorCount(projectId: string): Promise<number>;
    createAgent(options: {
        readonly workspace: string;
        readonly agentName: "coordinator";
        readonly title: string;
        readonly projectRole: "coordinator";
    }): Promise<{ readonly id: string; readonly workspace: string }>;
    addSession(projectId: string, sessionId: string): Promise<void>;
    grantFolders?(sessionId: string, folders: readonly string[]): Promise<void>;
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
    const workspace = project.folders[0] ?? project.files;
    try {
        if (project.folders.length === 0) mkdirSync(project.files, { recursive: true, mode: 0o700 });
        created = await services.createAgent({
            workspace,
            agentName: "coordinator",
            title,
            projectRole: "coordinator",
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

    // Grants make every listed folder a workspace for start_thread; the host grants folders added later too.
    await services.grantFolders?.(created.id, project.folders).catch(() => undefined);

    return {
        type: "agent_ready",
        agent_id: created.id,
        workspace: created.workspace,
    };
}

// Every listed folder is a start_thread write grant; the evaluator canonicalizes the tool path.
export function folderGrantProposals(folders: readonly string[]): PermissionGrantProposal[] {
    return folders.map((folder) => ({
        kind: "action" as const,
        when: {
            tool: "start_thread",
            verb: "write" as const,
            path: canonicalPermissionPath(folder),
        },
        scope: "session" as const,
        lifetime: "session" as const,
    }));
}

export interface FolderGrantStore {
    permissionGrants(): readonly PermissionGrant[];
    revokePermissionGrant(id: string): Promise<boolean>;
}

// A folder taken out of a project takes the start_thread grant that start added for it.
export async function revokeFolderGrant(store: FolderGrantStore, folder: string): Promise<number> {
    const path = canonicalPermissionPath(folder);
    const grants = store.permissionGrants().filter((grant) =>
        grant.kind === "action"
        && grant.when.tool === "start_thread"
        && grant.when.verb === "write"
        && grant.when.path === path
    );
    for (const grant of grants) await store.revokePermissionGrant(grant.id);
    return grants.length;
}
