import type { RegisteredAgentSummary } from "./agent-registry.ts";
import type { SessionFactName } from "../store/session-facts.ts";
import { connectHost } from "./connection.ts";

export interface ListAgentsOptions {
    readonly query?: string;
    readonly include?: readonly SessionFactName[];
    readonly live?: boolean;
    readonly limit?: number;
    readonly cursor?: string;
    readonly order?: "id" | "recent";
}

export interface ListedAgentsPage {
    readonly agents: readonly RegisteredAgentSummary[];
    readonly nextCursor?: string;
    readonly total?: number;
    readonly connectedClients?: number;
    readonly unavailableWorkers?: readonly string[];
    readonly unavailableWorkerReasons?: readonly { readonly id: string; readonly reason: string }[];
}

export async function listAgentsThroughHost(
    socketPath: string,
    responseTimeoutMs = 2_000,
): Promise<RegisteredAgentSummary[]> {
    return [...(await listAgentPageThroughHost(socketPath, {}, responseTimeoutMs))
        .agents];
}

export async function listAgentPageThroughHost(
    socketPath: string,
    options: ListAgentsOptions = {},
    responseTimeoutMs = 2_000,
): Promise<ListedAgentsPage> {
    const connection = await connectHost({ socketPath });
    try {
        await connection.send({
            type: "list_agents",
            ...(options.query === undefined ? {} : { query: options.query }),
            ...(options.include === undefined ? {} : { include: options.include }),
            ...(options.live === undefined ? {} : { live: options.live }),
            ...(options.limit === undefined ? {} : { limit: options.limit }),
            ...(options.cursor === undefined ? {} : { cursor: options.cursor }),
            ...(options.order === undefined ? {} : { order: options.order }),
        });
        const response = asRecord(await connection.receiveWithin(
            responseTimeoutMs,
            "Host agent list deadline exceeded",
        ));
        if (
            response?.type !== "agent_list"
            || !Array.isArray(response.agents)
            || !response.agents.every(isAgentSummary)
            || (response.unavailable_workers !== undefined
                && (!Array.isArray(response.unavailable_workers)
                    || !response.unavailable_workers.every((value) => typeof value === "string" && value.length > 0)))
            || (response.unavailable_worker_reasons !== undefined
                && (!Array.isArray(response.unavailable_worker_reasons)
                    || !response.unavailable_worker_reasons.every(isWorkerReason)))
            || !isOptionalCount(response.connected_clients)
        ) {
            throw new Error("Host returned an invalid agent list");
        }
        return {
            agents: response.agents,
            ...(Array.isArray(response.unavailable_worker_reasons)
                ? { unavailableWorkerReasons: response.unavailable_worker_reasons as { id: string; reason: string }[] }
                : {}),
            ...(Array.isArray(response.unavailable_workers)
                ? { unavailableWorkers: response.unavailable_workers as string[] }
                : {}),
            ...(typeof response.next_cursor === "string"
                    && response.next_cursor.length > 0
                ? { nextCursor: response.next_cursor }
                : {}),
            ...(typeof response.total === "number"
                    && Number.isSafeInteger(response.total)
                ? { total: response.total }
                : {}),
            ...(typeof response.connected_clients === "number"
                    && Number.isSafeInteger(response.connected_clients)
                ? { connectedClients: response.connected_clients }
                : {}),
        };
    } finally {
        connection.close();
    }
}

function isWorkerReason(value: unknown): boolean {
    const row = asRecord(value);
    return typeof row?.id === "string" && row.id.length > 0
        && typeof row.reason === "string" && row.reason.length > 0;
}

function isAgentSummary(value: unknown): value is RegisteredAgentSummary {
    const agent = asRecord(value);
    return typeof agent?.id === "string"
        && agent.id.length > 0
        && (agent.name === undefined || typeof agent.name === "string")
        && typeof agent.workspace === "string"
        && agent.workspace.length > 0
        && (agent.chat === undefined || agent.chat === true)
        && typeof agent.session_path === "string"
        && agent.session_path.length > 0
        && (agent.kind === "interactive" || agent.kind === "background")
        && (
            agent.status === "idle"
            || agent.status === "working"
            || agent.status === "waiting"
            || agent.status === "completed"
            || agent.status === "closed"
            || agent.status === "failed"
        )
        && typeof agent.live === "boolean"
        && isOptionalPid(agent.worker_pid)
        && isOptionalPid(agent.supervisor_pid)
        && isOptionalPositiveSafeInteger(agent.background_commands)
        && (agent.title === undefined || typeof agent.title === "string")
        && (agent.has_user_content === undefined
            || typeof agent.has_user_content === "boolean")
        && isOptionalCount(agent.attached_clients)
        && (
            agent.forked_from === undefined
            || (
                typeof agent.forked_from === "string"
                && agent.forked_from.length > 0
            )
        )
        && (
            agent.parent_id === undefined
            || (
                typeof agent.parent_id === "string"
                && agent.parent_id.length > 0
            )
        )
        && (
            agent.size_bytes === undefined
            || (
                typeof agent.size_bytes === "number"
                && Number.isSafeInteger(agent.size_bytes)
                && agent.size_bytes >= 0
            )
        )
        && isOptionalTimestamp(agent.created_at)
        && isOptionalTimestamp(agent.updated_at)
        && (agent.imported_from === undefined
            || isImportedSessionSummary(agent.imported_from))
        // Facts are opaque to the listing contract: an older client that never asked for them must not reject a row that carries them.
        && (agent.facts === undefined || asRecord(agent.facts) !== undefined);
}

function isImportedSessionSummary(value: unknown): boolean {
    const imported = asRecord(value);
    return imported !== undefined
        && (imported.tool === "claude-code" || imported.tool === "codex")
        && typeof imported.source_session_id === "string"
        && imported.source_session_id.length > 0
        && isOptionalTimestamp(imported.source_started_at)
        && imported.source_started_at !== undefined
        && typeof imported.message_count === "number"
        && Number.isSafeInteger(imported.message_count)
        && imported.message_count > 0
        && typeof imported.last_message_id === "string"
        && imported.last_message_id.length > 0;
}

function isOptionalPid(value: unknown): boolean {
    return value === undefined
        || (typeof value === "number" && Number.isSafeInteger(value) && value > 0);
}

function isOptionalPositiveSafeInteger(value: unknown): boolean {
    return value === undefined
        || (typeof value === "number" && Number.isSafeInteger(value) && value > 0);
}

function isOptionalCount(value: unknown): boolean {
    return value === undefined
        || (typeof value === "number" && Number.isSafeInteger(value) && value >= 0);
}

function isOptionalTimestamp(value: unknown): boolean {
    return value === undefined
        || (typeof value === "string" && !Number.isNaN(Date.parse(value)));
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
    return typeof value === "object" && value !== null && !Array.isArray(value)
        ? value as Record<string, unknown>
        : undefined;
}
