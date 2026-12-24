import type {
    ModelReasoningEffort,
    ModelSubstitution,
    ModelTool,
    ToolPresentation,
} from "../model/types.ts";
import type { ApprovalMode } from "../sdk/permissions.ts";
import type { JsonObject } from "../sdk/hooks.ts";
import type { ToolRuntime } from "./runtime.ts";
import type { AgentSnapshot } from "../agents/snapshot.ts";

export interface ToolOutput {
    /** Image files returned by the tool, copied into the owning session. */
    readonly imagePaths?: readonly string[];
    readonly kind: "output";
    readonly output: string;
    readonly isError: boolean;
    readonly exitCode?: number;
    /** A host-owned process the result made available for later tool calls. */
    readonly processId?: string;
    readonly presentation?: ToolPresentation;
    /**
     * Models the tool's own work ran on instead of the ones it was asked for.
     * The prose already sits in `output` so it survives replay; these rows are
     * what a client reads to render the substitution the same way it renders a
     * substitution on the session's own model.
     */
    readonly substitutions?: readonly ModelSubstitution[];
}

/**
 * Plain host-owned completion state for an effect. The engine carries this
 * inert value across its durable commit boundary but never interprets it.
 */
export interface AppliedToolEffectOutput extends ToolOutput {
    readonly afterCommit?: CommitEffect;
}

export interface CommitEffect {
    readonly key: string;
    readonly data: JsonObject;
}

export type ApplyCommittedToolEffect = (effect: CommitEffect) => Promise<void>;

export interface SpawnSubagentEffect {
    readonly type: "spawn_subagent";
    readonly description: string;
    readonly model?: string;
    readonly reasoningEffort?: ModelReasoningEffort;
    /** An agent the child selects, by name. */
    readonly agent?: string;
}

export interface SpawnAsyncSubagentEffect {
    readonly type: "spawn_async_subagent";
    readonly description: string;
    readonly model?: string;
    readonly reasoningEffort?: ModelReasoningEffort;
    /** An agent the child selects, by name. */
    readonly agent?: string;
}

export interface MessageSubagentEffect {
    readonly type: "message_subagent";
    readonly subagentId: string;
    readonly message: string;
    /** Added by the host from the sending session. The tool never sets it. */
    readonly userWords?: string;
}

export interface ListSubagentsEffect {
    readonly type: "list_subagents";
    readonly cursor?: string;
    readonly limit?: number;
}

export interface ReadSubagentEffect {
    readonly type: "read_subagent";
    readonly subagentId: string;
    /** Encoded history cursor from a previous `history.next`. */
    readonly cursor?: string;
    readonly limit?: number;
    readonly requestsOffset?: number;
    readonly requestId?: string;
    readonly requestOffset?: number;
}

export interface InterruptSubagentEffect {
    readonly type: "interrupt_subagent";
    readonly subagentId: string;
}

export interface AnswerSubagentApprovalEffect {
    readonly type: "answer_subagent_approval";
    readonly subagentId: string;
    readonly requestId: string;
    readonly decision: "allow_once" | "deny";
    readonly reason?: string;
}

export interface AskParentEffect {
    readonly type: "ask_parent";
    readonly question: string;
}

export interface AnswerSubagentEffect {
    readonly type: "answer_subagent";
    readonly subagentId: string;
    readonly requestId: string;
    readonly answer: string;
}

export interface CloseSubagentEffect {
    readonly type: "close_subagent";
    readonly subagentId: string;
}

export interface CloseSubagentResult {
    readonly requested_subagent_id: string;
    readonly closed: boolean;
    readonly reason: "closed" | "not_found" | "not_owned" | "failed";
    readonly session_retained?: boolean;
}

export interface NotifyParentEffect {
    readonly type: "notify_parent";
    readonly message: string;
}

/**
 * Runs pool admission for exact `provider/model` identifiers. The engine
 * owner resolves it through the same admission service the client's checklist
 * uses; there is no separate agent path into the pool.
 */
export interface PoolAddEffect {
    readonly type: "pool_add";
    readonly models: readonly string[];
}

/**
 * Reads the host's live session table for the caller's workspace. Detailed
 * inspection is explicit because repository and session diagnostics are much
 * larger than the identity needed for ordinary peer messaging.
 */
export interface AgentRosterEffect {
    readonly type: "agent_roster";
    readonly details: boolean;
}

export interface AgentSendEffect {
    readonly type: "agent_send";
    readonly to: string;
    readonly text: string;
    readonly replyTo?: number;
}

export interface AgentInboxEffect {
    readonly type: "agent_inbox";
    readonly messageId?: number;
}

export interface StartThreadEffect {
    readonly type: "start_thread";
    readonly title: string;
    readonly brief: string;
    readonly folder?: string;
}

export interface MessageThreadEffect {
    readonly type: "message_thread";
    readonly threadId: string;
    readonly message: string;
}

export interface ReadThreadEffect {
    readonly type: "read_thread";
    readonly threadId: string;
    readonly limit?: number;
    readonly messageId?: string;
    readonly offset?: number;
}

export interface ThreadStatusEffect {
    readonly type: "thread_status";
}

export interface CloseThreadEffect {
    readonly type: "close_thread";
    readonly threadId: string;
}

export type ThreadReportStatus = "working" | "needs_you" | "ready_for_review" | "done";

export interface ReportThreadEffect {
    readonly type: "report_thread";
    readonly status: ThreadReportStatus;
    readonly summary: string;
}

export interface ReadDescriptionEffect {
    readonly type: "read_description";
}

export interface WriteDescriptionEffect {
    readonly type: "write_description";
    readonly text: string;
    readonly baseVersion: string;
}

export type ProjectDescriptionEffect = ReadDescriptionEffect | WriteDescriptionEffect;

export type ProjectThreadEffect =
    | StartThreadEffect
    | MessageThreadEffect
    | ReadThreadEffect
    | ThreadStatusEffect
    | CloseThreadEffect
    | ReportThreadEffect;

export type ToolEffect =
    | SpawnSubagentEffect
    | SpawnAsyncSubagentEffect
    | MessageSubagentEffect
    | ReadSubagentEffect
    | ListSubagentsEffect
    | InterruptSubagentEffect
    | AnswerSubagentApprovalEffect
    | AskParentEffect
    | AnswerSubagentEffect
    | CloseSubagentEffect
    | NotifyParentEffect
    | PoolAddEffect
    | AgentRosterEffect
    | AgentSendEffect
    | AgentInboxEffect
    | ProjectThreadEffect
    | ProjectDescriptionEffect;

export interface AskUserChoice {
    readonly id: string;
    readonly label: string;
    /**
     * One line saying what picking this means, shown under the label. Prose,
     * not a rendering: a choice that needs to be seen wants a preview.
     */
    readonly description?: string;
    /**
     * A concrete rendering of what this choice means: a mockup, a diff, a
     * snippet. Shown verbatim in a monospace box beside the choices, so it
     * carries no markup and the client owes it no styling.
     */
    readonly preview?: string;
    /**
     * The asker's preferred choice. At most one choice on a question may
     * carry this. Clients list that choice first.
     */
    readonly recommended?: true;
}

export interface AskUserInteraction {
    readonly type: "ask_user";
    readonly question: string;
    readonly choices: readonly AskUserChoice[];
}

export interface ToolEffectContext {
    /** Durable parent identity for effects that create delegated sessions. */
    readonly sessionId?: string;
    readonly approvalMode: ApprovalMode;
    readonly provider?: string;
    readonly model: string;
    readonly reasoningEffort?: ModelReasoningEffort;
    /**
     * The agent the spawning session has selected.
     *
     * A spawn intersects its own agent's lists with these, so delegation can
     * only narrow what is reachable. Absent means the parent is on `default`
     * and has nothing to narrow against.
     */
    readonly selectedAgent?: AgentSnapshot;
    /**
     * The parent session's resolved unavailable tool names. A delegated
     * session also adds what the current config makes unavailable.
     */
    readonly unavailableTools?: readonly string[];
    /** What the user themselves asked for in this session, for the approval classifier of a delegated one. */
    readonly userWords?: string;
}

export interface ToolEffectRequest {
    readonly kind: "effect";
    readonly effect: ToolEffect;
}

export interface ToolInteractionRequest {
    readonly kind: "interaction";
    readonly interaction: AskUserInteraction;
}

export type ApplyToolEffect = (
    effect: ToolEffect,
    signal: AbortSignal,
    context: ToolEffectContext,
) => Promise<AppliedToolEffectOutput>;

// Tools either finish with text or return a plain-data request for the engine
// owner to resolve. Live loops, stores, UI objects, and AbortControllers never
// cross this boundary.
export type ToolExecutionResult =
    | ToolOutput
    | ToolEffectRequest
    | ToolInteractionRequest;

export type PermissionInputKind = "path" | "url";
export type PermissionInputVerb = "read" | "write" | "delete";

/**
 * Declares that one of a tool's string inputs names a filesystem path or a
 * URL, so the permission engine can gate it the same way it gates bash
 * commands, instead of only structured file tools getting checked.
 */
export interface PermissionInputSpec {
    readonly field: string;
    readonly kind: PermissionInputKind;
    readonly verb: PermissionInputVerb;
}

/**
 * Where a tool's work happens, for Airlock's router.
 *
 * - `vm`: on the user's files or the network, and Airlock runs it in the VM.
 * - `internal`: inside Vera on Vera's own state (threads, subagents, asking
 *   the person); it never touches the user's machine.
 * - `host`: on the user's machine outside the VM. Airlock refuses it.
 * - `host_approval`: on the user's machine, and only with the person's
 *   approval. Airlock refuses it too, since nobody is there to approve.
 *
 * A tool that declares nothing is `host`.
 */
export type ToolPlacement = "vm" | "internal" | "host" | "host_approval";

export type CoreToolGroup = "files_shell" | "web" | "subagents" | "peers" | "models" | "ask_user";

export interface RegisteredTool {
    readonly definition: ModelTool;
    /** The group a built-in tool is listed under. Extension tools are grouped by their extension. */
    readonly group?: CoreToolGroup;
    /** The extension that registered an extension tool. Absent for built-in tools. */
    readonly extensionId?: string;
    /** Where the tool runs. See `ToolPlacement`; absent means `host`. */
    readonly placement?: ToolPlacement;
    /** Session provenance required before this tool may be offered or run. */
    readonly invocation?: "top_level";
    /** Agents that may be offered and run this tool. Absent means every agent. */
    readonly agents?: readonly string[];
    /** Offered only when the session may also run one of these tools. */
    readonly requiresTools?: readonly string[];
    /** Absent or true offers the tool; false waits for a `tool_loading` entry set to always. */
    readonly enabledByDefault?: boolean;
    readonly parallel?: boolean;
    readonly effectType?: ToolEffect["type"];
    /** A deliberately recognized permission operation for this whole tool. */
    readonly permissionOperation?: string;
    readonly requiresUserInteraction?: boolean;
    /** Path/URL inputs to gate by permission rules. See `PermissionInputSpec`. */
    readonly permissionInputs?: readonly PermissionInputSpec[];
    readonly commandInput?: string;
    execute(
        input: Readonly<Record<string, unknown>>,
        context: ToolRuntime,
        signal: AbortSignal,
    ): Promise<ToolExecutionResult>;
}

/** Plain metadata for carrying an extension tool across a worker boundary. */
export type RegisteredToolDefinition = Pick<RegisteredTool,
    "definition" | "invocation" | "agents" | "enabledByDefault" | "commandInput"
    | "permissionOperation" | "permissionInputs" | "placement" | "extensionId"
>;
