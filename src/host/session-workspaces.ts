import type { AgentRegistry, RegisteredAgentSummary } from "./agent-registry.ts";

export interface IndexedSessionWorkspace {
    readonly workspace: string;
    readonly resident: boolean;
}

export type SessionWorkspaceLookup = (id: string) => Promise<string | null>;

export async function workspaceFromSessionIndex(
    id: string,
    registry: Pick<AgentRegistry, "agents">,
    stored: ReadonlyMap<string, RegisteredAgentSummary>,
    ready: Promise<unknown>,
): Promise<IndexedSessionWorkspace | null> {
    await ready;
    const resident = registry.agents.get(id);
    if (resident !== undefined) return { workspace: resident.agent.workspace, resident: true };
    const summary = stored.get(id);
    return summary === undefined ? null : { workspace: summary.workspace, resident: false };
}

interface WorkspaceEndpoint {
    indexedWorkspace(id: string): Promise<IndexedSessionWorkspace | null>;
}

interface WorkspaceWorker {
    readonly endpoint: WorkspaceEndpoint;
    readonly ready: () => boolean;
    readonly generation: () => number;
}

export async function workspaceFromSessionWorkers(
    id: string, host: WorkspaceEndpoint, workers: readonly WorkspaceWorker[],
): Promise<string | null> {
    if (workers.some((worker) => !worker.ready())) throw new Error("The session process is unavailable.");
    const generations = workers.map((worker) => worker.generation());
    const results = await Promise.all([
        host.indexedWorkspace(id),
        ...workers.map((worker) => worker.endpoint.indexedWorkspace(id)),
    ]);
    if (workers.some((worker, index) => !worker.ready() || worker.generation() !== generations[index])) {
        throw new Error("The session process is unavailable.");
    }
    return (results.find((result) => result?.resident) ?? results.find((result) => result !== null))?.workspace ?? null;
}
