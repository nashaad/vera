import { isAbsolute } from "node:path";

import type { CreateAgentUnattended } from "./unattended.ts";
import type { CreateAgentLimits } from "./session-limits.ts";
import { connectHost } from "./connection.ts";
import type { UserMessage } from "../model/types.ts";
import type { StartupProfile } from "../startup-profile.ts";

export interface ReadyAgent {
    readonly id: string;
    readonly workspace: string;
    readonly location?: ReadyAgentLocation;
}

export interface ReadyAgentLocation {
    readonly socket_path: string;
    readonly worker_id: string;
    readonly worker_generation: number;
}

export interface BranchedAgent extends ReadyAgent {
    readonly prompt?: UserMessage;
}

export class AgentStartError extends Error {
    constructor(
        readonly operation: "create" | "resume",
        readonly reason?: string,
        readonly reasonCode?: "provider_unavailable",
        readonly provider?: string,
    ) {
        super(reason ?? `Resident agent ${operation} failed`);
        this.name = "AgentStartError";
    }
}

export class AgentBranchError extends Error {
    constructor(
        readonly reason: "unsupported_options" | "source_unavailable" | "failed",
    ) {
        super(reason === "unsupported_options"
            ? "Resident host does not support branch options"
            : reason === "source_unavailable"
                ? "Source agent is unavailable for branching"
                : "Resident agent branch failed");
        this.name = "AgentBranchError";
    }
}

export class AgentBranchCommitError extends Error {
    constructor(
        readonly agentId: string,
        options?: ErrorOptions,
    ) {
        super("Host did not confirm the agent branch commit", options);
        this.name = "AgentBranchCommitError";
    }
}

export interface AgentStartRoots {
    readonly writeRoots?: readonly string[] | undefined;
    readonly readRoots?: readonly string[] | undefined;
}

// The host drops agent, model and effort unless it offers agent.create-options.v1.
export interface AgentStartOptions extends AgentStartRoots {
    readonly agent?: string | undefined;
    readonly model?: string | undefined;
    readonly effort?: string | undefined;
    readonly unattended?: CreateAgentUnattended | undefined;
    readonly limits?: CreateAgentLimits | undefined;
    readonly signal?: AbortSignal | undefined;
}

export function createAgentThroughHost(
    socketPath: string,
    workspace: string | undefined,
    approvalMode?: string,
    lifetime?: "ephemeral" | "durable",
    startupProfile: StartupProfile = "default",
    notesOffer?: boolean,
    options: AgentStartOptions = {},
): Promise<ReadyAgent> {
    const { writeRoots, readRoots, agent, model, effort, unattended, limits, signal } = options;
    return requestAgentStart(socketPath, signal, {
        type: "create_agent",
        ...(workspace === undefined ? {} : { workspace }),
        ...(approvalMode === undefined
            ? {}
            : { approval_mode: approvalMode }),
        ...(lifetime === undefined ? {} : { lifetime }),
        ...(startupProfile === "default"
            ? {}
            : { startup_profile: startupProfile }),
        ...(notesOffer === true ? { notes_offer: true } : {}),
        ...(writeRoots === undefined || writeRoots.length === 0
            ? {}
            : { write_roots: writeRoots }),
        ...(readRoots === undefined || readRoots.length === 0
            ? {}
            : { read_roots: readRoots }),
        ...(agent === undefined ? {} : { agent }),
        ...(model === undefined ? {} : { model }),
        ...(effort === undefined ? {} : { effort }),
        ...(unattended === undefined ? {} : { unattended }),
        ...(limits === undefined ? {} : { limits }),
    });
}

export function resumeAgentThroughHost(
    socketPath: string,
    sessionPath: string,
): Promise<ReadyAgent> {
    return requestAgentStart(socketPath, undefined, {
        type: "resume_agent",
        session_path: sessionPath,
    });
}

export async function syncAgentContextThroughHost(
    socketPath: string,
    agentId: string,
    signal?: AbortSignal,
): Promise<{
    readonly outcome:
        | "synced"
        | "unchanged"
        | "busy"
        | "stale_cursor"
        | "not_found"
        | "failed";
    readonly turns: number;
}> {
    const connection = await connectHost({
        socketPath,
        ...(signal === undefined ? {} : { signal }),
    });
    const abort = (): void => connection.close();
    signal?.addEventListener("abort", abort, { once: true });
    try {
        signal?.throwIfAborted();
        await connection.send({ type: "sync_agent_context", agent_id: agentId });
        const response = asRecord(await connection.receive());
        if (
            response?.type !== "agent_context_synced"
            || (response.outcome !== "synced"
                && response.outcome !== "unchanged"
                && response.outcome !== "busy"
                && response.outcome !== "stale_cursor"
                && response.outcome !== "not_found"
                && response.outcome !== "failed")
            || !Number.isSafeInteger(response.turns)
            || (response.turns as number) < 0
        ) {
            throw new Error("Host returned an invalid context sync response");
        }
        return {
            outcome: response.outcome,
            turns: response.turns as number,
        };
    } finally {
        signal?.removeEventListener("abort", abort);
        connection.close();
    }
}

export async function branchAgentThroughHost(
    socketPath: string,
    sourceAgentId: string,
    position: "before" | "at",
    entryId?: string,
    options: {
        readonly approvalMode?: string;
        readonly lifetime?: "ephemeral" | "durable";
        readonly initialMessages?: readonly UserMessage[];
        readonly hideInheritedMessages?: boolean;
        readonly signal?: AbortSignal;
    } = {},
): Promise<BranchedAgent> {
    const connection = await connectHost({
        socketPath,
        ...(options.signal === undefined ? {} : { signal: options.signal }),
    });
    const abort = (): void => connection.close();
    options.signal?.addEventListener("abort", abort, { once: true });
    const requiresCommit = options.lifetime === "ephemeral";
    try {
        options.signal?.throwIfAborted();
        await connection.send({
            type: "branch_agent",
            source_agent_id: sourceAgentId,
            position,
            ...(entryId === undefined ? {} : { entry_id: entryId }),
            ...(options.approvalMode === undefined
                ? {}
                : { approval_mode: options.approvalMode }),
            ...(options.lifetime === "ephemeral"
                ? { lifetime: "ephemeral" as const }
                : {}),
            ...(options.initialMessages === undefined
                || options.initialMessages.length === 0
                ? {}
                : { initial_messages: options.initialMessages }),
            ...(options.hideInheritedMessages === true
                ? { hide_inherited_messages: true }
                : {}),
        });
        const response = asRecord(await connection.receive());
        if (response?.type === "agent_branch_failed") {
            const reason = response.reason === "unsupported_options"
                    || response.reason === "source_unavailable"
                    || response.reason === "failed"
                ? response.reason
                : "failed";
            throw new AgentBranchError(reason);
        }
        if (
            response?.type !== "agent_branched"
            || typeof response.agent_id !== "string"
            || response.agent_id.length === 0
            || typeof response.workspace !== "string"
            || response.workspace.length === 0
            || !isOptionalUserPrompt(response.prompt)
            || (response.requires_commit !== undefined
                && response.requires_commit !== true)
            || (requiresCommit && response.requires_commit !== true)
        ) {
            throw new Error("Host returned an invalid agent branch response");
        }
        if (response.requires_commit === true) {
            try {
                await connection.send({
                    type: "commit_agent_branch",
                    agent_id: response.agent_id,
                });
                const committed = asRecord(await connection.receive());
                if (
                    committed?.type !== "agent_branch_committed"
                    || committed.agent_id !== response.agent_id
                ) {
                    throw new Error("Invalid branch commit response");
                }
            } catch (error) {
                throw new AgentBranchCommitError(response.agent_id, {
                    cause: error,
                });
            }
        }
        return {
            id: response.agent_id,
            workspace: response.workspace,
            ...(response.prompt === undefined
                ? {}
                : { prompt: structuredClone(response.prompt) }),
        };
    } catch (error) {
        if (error instanceof AgentBranchCommitError) {
            throw error;
        }
        if (options.signal?.aborted) {
            throw options.signal.reason;
        }
        throw error;
    } finally {
        options.signal?.removeEventListener("abort", abort);
        connection.close();
    }
}

interface CreateAgentMessage {
    readonly type: "create_agent";
    readonly workspace?: string;
    readonly approval_mode?: string;
    readonly lifetime?: "ephemeral" | "durable";
    readonly startup_profile?: StartupProfile;
    readonly notes_offer?: true;
    readonly write_roots?: readonly string[];
    readonly read_roots?: readonly string[];
    readonly agent?: string;
    readonly model?: string;
    readonly effort?: string;
    readonly unattended?: CreateAgentUnattended;
    readonly limits?: CreateAgentLimits;
}

interface ResumeAgentMessage {
    readonly type: "resume_agent";
    readonly session_path: string;
}

type StartAgentMessage = CreateAgentMessage | ResumeAgentMessage;

async function requestAgentStart(
    socketPath: string,
    signal: AbortSignal | undefined,
    request: StartAgentMessage,
): Promise<ReadyAgent> {
    const connection = await connectHost({ socketPath, ...(signal === undefined ? {} : { signal }) });
    const abort = (): void => connection.close();
    signal?.addEventListener("abort", abort, { once: true });
    try {
        signal?.throwIfAborted();
        await connection.send(request);
        const response = asRecord(await connection.receive());
        if (
            response?.type === "agent_start_failed"
            && response.operation === operationOf(request)
        ) {
            const providerUnavailable =
                response.reason_code === "provider_unavailable"
                && typeof response.provider === "string"
                && response.provider.length > 0;
            throw new AgentStartError(
                operationOf(request),
                typeof response.reason === "string"
                        && response.reason.length > 0
                    ? response.reason
                    : undefined,
                providerUnavailable
                    ? "provider_unavailable"
                    : undefined,
                providerUnavailable
                    ? response.provider as string
                    : undefined,
            );
        }
        if (
            response?.type !== "agent_ready"
            || typeof response.agent_id !== "string"
            || response.agent_id.length === 0
            || typeof response.workspace !== "string"
            || response.workspace.length === 0
        ) {
            throw new Error("Host returned an invalid agent startup response");
        }
        const hasLocation = response.socket_path !== undefined
            || response.worker_id !== undefined
            || response.worker_generation !== undefined;
        if (hasLocation && (
            typeof response.socket_path !== "string"
            || !isAbsolute(response.socket_path)
            || typeof response.worker_id !== "string"
            || response.worker_id.length === 0
            || !Number.isSafeInteger(response.worker_generation)
            || (response.worker_generation as number) <= 0
        )) {
            throw new Error("Host returned an invalid agent startup response");
        }
        return {
            id: response.agent_id,
            workspace: response.workspace,
            ...(hasLocation ? { location: {
                socket_path: response.socket_path as string,
                worker_id: response.worker_id as string,
                worker_generation: response.worker_generation as number,
            } } : {}),
        };
    } finally {
        signal?.removeEventListener("abort", abort);
        connection.close();
    }
}

function operationOf(request: StartAgentMessage): "create" | "resume" {
    return request.type === "create_agent" ? "create" : "resume";
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
    return typeof value === "object" && value !== null && !Array.isArray(value)
        ? value as Record<string, unknown>
        : undefined;
}

function isOptionalUserPrompt(value: unknown): value is UserMessage | undefined {
    if (value === undefined) return true;
    const prompt = asRecord(value);
    return prompt?.role === "user"
        && Array.isArray(prompt.content)
        && prompt.content.every((item) => {
            const content = asRecord(item);
            return (
                content?.type === "text"
                && typeof content.text === "string"
            ) || (
                content?.type === "image_attachment"
                && typeof content.attachmentId === "string"
                && content.attachmentId.length > 0
            );
        });
}
