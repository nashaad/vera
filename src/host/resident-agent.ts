import type { ClientToolServices } from "../tools/client-tools.ts";
import type { RegisteredToolDefinition, ToolOutput } from "../tools/types.ts";
import { randomUUID } from "node:crypto";
import type { HostModelCatalogSettings } from "./model-catalog-settings.ts";
import type { HostPromptCommand, WorkRowFacts } from "./protocol.ts";
import type { ThreadBrief } from "../model/types.ts";
import type { ForwardedPrompt } from "../model/forwarded-source.ts";

import { AsyncQueue } from "../engine/async-queue.ts";
import {
    AttachmentUpdateQueue,
    type AttachmentFilter,
    type AttachmentQueueLimits,
    type PendingAttachmentUpdate,
} from "./attachment-update-queue.ts";
import type {
    AgentStatus,
    AgentUpdate,
    ClientCommand,
    OneshotRejectedUpdate,
    OneshotResultUpdate,
    HistoryUpdate,
    TranscriptEntry,
    ImageAttachedUpdate,
    SessionFolderReplyUpdate,
    SessionNameReplyUpdate,
    TimelineReplyUpdate,
    TurnFinishedUpdate,
    CompactionUpdate,
} from "../engine/protocol.ts";
import {
    isTimelineCommand,
    isTimelineReplyUpdate,
    isSessionFolderCommand,
    isSessionFolderReplyUpdate,
    isSessionNameReplyUpdate,
    isOneshotReplyUpdate,
} from "../engine/protocol.ts";
import type { EngineEvent, UiRequest, UiResponse } from "../engine/events.ts";
import { EngineUpdateFacts, type HostTurnFinishedUpdate } from "./update-facts.ts";
import { UnattendedAnswers } from "./unattended.ts";
import type { SessionUnattended } from "../store/session-unattended.ts";
import type { SessionLimitMeter } from "./session-limits.ts";
import { PromptRequestIds } from "./prompt-request-ids.ts";
import { HOST_CAPABILITY_AGENT_OUTPUT_SCHEMA } from "./capabilities.ts";
import type { ImageReadResult } from "../attachments/service.ts";
import { outputSchemaProblem, readOutput } from "./output-schema.ts";
import type { MessageChannel } from "../engine/message-channel.ts";
import {
    historyPageAroundFromEntries,
    historyPageFromEntries,
    type HistoryPageResult,
    type OverviewData,
    type OverviewRequest,
} from "./history-page.ts";
import type { EngineCommand } from "../engine/timeline-control.ts";
import {
    scaleProjectionTo,
    type ContextMeasurement,
} from "../engine/context-measurement.ts";
import type { ContextInventory } from "../core-extensions/context/context-data.ts";

export class AgentDetachedError extends Error {
    constructor() {
        super("Agent client is detached");
        this.name = "AgentDetachedError";
    }
}

export class ResidentAgentTurnsHeldError extends Error {
    constructor() {
        super("Resident agent is not accepting turns while Vera stops");
        this.name = "ResidentAgentTurnsHeldError";
    }
}

export class ResidentAgentClosedError extends Error {
    constructor() {
        super("Resident agent is closed");
        this.name = "ResidentAgentClosedError";
    }
}

export class SessionBlockedError extends Error {
    constructor(message: string) {
        super(message);
        this.name = "SessionBlockedError";
    }
}

export class SessionStoppedError extends SessionBlockedError {
    constructor() {
        super("The session was stopped and waits for the user, so the message was not sent.");
        this.name = "SessionStoppedError";
    }
}

export class AgentCommandQueueFullError extends Error {
    constructor() {
        super("Resident agent command queue is full");
        this.name = "AgentCommandQueueFullError";
    }
}

export interface ResidentAgentOptions {
    readonly prepareModelCatalog?: () => Promise<void>;
    /** The absolute session file of a durable session. Absent for an ephemeral one. */
    readonly sessionPath?: string;
    /** Reads a page outside the current checkpoint from the owner's store. */
    readonly historyPageSource?: (
        before: string,
    ) => HistoryPageResult | Promise<HistoryPageResult>;
    /** Reads a bounded page containing `around` from the owner's store when outside the checkpoint. */
    readonly historyPageAroundSource?: (
        around: string,
    ) => HistoryPageResult | Promise<HistoryPageResult>;
    /** Reads the active branch for the session overview at request time. */
    readonly overviewSource?: (
        request: OverviewRequest,
    ) => OverviewData | Promise<OverviewData>;
    /** True when the session file holds messages older than the engine's first live entry. */
    readonly olderHistoryOnDisk?: () => boolean;
    readonly modelCatalogFacts?: () => Pick<HostModelCatalogSettings, "providerCatalogs" | "selectionCleared">;
    readonly maxPendingCommands?: number;
    readonly clientPromptRefusal?: string | (() => string | undefined);
    /** Holds turns: a prompt throws and a delivery wake is left for the next host. */
    readonly turnsHeld?: () => boolean;
    /** A stopped session takes client prompts and starts no turn by itself. */
    readonly stopHold?: () => "held" | "restarting" | undefined;
    readonly onClientStop?: () => void;
    readonly onClientPrompt?: () => void;
    readonly onClientRelease?: () => void;
    readonly createAttachmentId?: () => string;
    readonly readImage?: (attachmentId: string) => Promise<ImageReadResult>;
    readonly attachImage?: (
        path: string,
        signal: AbortSignal,
        sourcePath?: string,
    ) => Promise<ImageAttachedUpdate["attachment"]>;
    readonly onRunStateChanged?: () => void;
    /** Called after attached clients have the update. */
    readonly onTurnFinished?: (update: TurnFinishedUpdate) => void;
    /** Called after attached clients have the started update. */
    readonly onCompactionStarted?: (update: CompactionUpdate) => void;
    /** Called after an update that may change status, the open request, or context. */
    readonly onSessionFactsChanged?: (update: AgentUpdate) => void;
    /** Returns the refusal text while the session is blocked; read at each turn start. */
    readonly turnStartRefusal?: () => string | undefined;
    readonly onSessionUsed?: () => void;
    /** Set for a session with nobody to answer. Its requests are answered here, never left open. */
    readonly unattended?: SessionUnattended;
    readonly limits?: SessionLimitMeter;
    /** Aborts the running turn when its deadline passes. */
    readonly onTurnDeadline?: (reason: string) => void;
    /** Names the agent a recorded delivery's subagent ran as, looked up by delivery ID. */
    readonly deliveryAgentName?: (deliveryId: string) => string | undefined;
    /** Stop notices no turn has read yet. The engine's history leaves them out. */
    readonly unreadStopNotices?: () => readonly StopNoticeEntry[];
}

const SESSION_FACT_UPDATES: ReadonlySet<AgentUpdate["type"]> = new Set([
    "status",
    "user_prompt",
    "ui_request",
    "ui_request_closed",
    "context",
    "turn_finished",
    "agent_failed",
    "history",
]);

interface QueuedCommand {
    readonly command: EngineCommand;
    readonly countsTowardLimit: boolean;
}

export interface AttachmentTools {
    readonly definitions: readonly RegisteredToolDefinition[];
    run(name: string, input: Readonly<Record<string, unknown>>, signal: AbortSignal): Promise<ToolOutput>;
}

export interface AgentAttachment
    extends MessageChannel<ClientCommand, AgentUpdate> {
    receivePending(signal?: AbortSignal): Promise<PendingAttachmentUpdate>;
    detach(): void;
}

export type StopNoticeEntry = Extract<TranscriptEntry, { readonly kind: "delivery" }>;

export class ResidentAgent {
    readonly id: string;
    readonly workspace: string;
    readonly engine: MessageChannel<AgentUpdate, EngineCommand>;

    private readonly attachmentTools = new Map<string, AttachmentTools>();
    readonly clientTools: ClientToolServices = {
        list: async (owner) => this.attachmentTools.get(owner)?.definitions ?? [],
        run: async (owner, name, input, signal) => {
            const tools = this.attachmentTools.get(owner);
            if (!tools?.definitions.some((tool) => tool.definition.name === name)) {
                return { kind: "output", output: "The submitting client is unavailable.", isError: true };
            }
            return tools.run(name, input, signal);
        },
    };

    private readonly inbound = new AsyncQueue<QueuedCommand>();
    private readonly engineFacts = new EngineUpdateFacts();
    private readonly requestIds = new PromptRequestIds();
    private readonly attachments = new Map<string, AttachmentUpdateQueue>();
    // When the last client let go, or when the session was loaded if none has attached since.
    private unheldAt = Date.now();
    private readonly attachmentListeners = new Set<
        (attached: boolean) => void
    >();
    private readonly issuedAttachmentIds = new Set<string>();
    private readonly imageAttachmentTasks = new Map<string, Set<AbortController>>();
    // Only the latest page of the engine history; older pages are read from the session file.
    private checkpoint: HistoryUpdate = pagedTail({
        type: "history",
        entries: [],
        seq: 0,
    });
    // Unread stop notices that clients are shown, by delivery ID.
    private readonly shownStopNotices = new Set<string>();
    private lastContext: ContextMeasurement | undefined;
    private contextInventorySource: (() => ContextInventory | undefined | Promise<ContextInventory | undefined>) | undefined;
    private updatesAfterCheckpoint: AgentUpdate[] = [];
    private currentStatus: AgentStatus = "idle";
    private openRequests = new Map<string, UiRequest>();
    private readonly outOfBandRequests = new Set<string>();
    private currentTool: string | undefined;
    private turnStartedAt: number | undefined;
    private waitingStartedAt: number | undefined;
    private lastTool: WorkRowFacts["last_tool"];
    private lastSequence = 0;
    private terminalFailure: AgentUpdate | undefined;
    private isClosed = false;
    private pendingCommandCount = 0;
    private pendingPromptCommands = 0;
    private unstartedPrompts = 0;
    // Prompts in the engine's last queue snapshot. A prompt that starts a turn directly is never listed there.
    private queuedPromptCount = 0;
    private notifiedStatus: AgentStatus = "idle";
    // Wakes the engine took that have neither started a turn nor been discarded; one may sit queued behind a running turn.
    private outstandingDeliveryWakes = 0;
    private startedTurnActive = false;
    private deliveryTurnQueued = false;
    // While the engine's router is halted it drops prompts, so the host does not count them.
    private routerHalted = false;
    // A worker clears its own halt after the cut turn ends, which the host sees as turn_finished.
    private haltClearsOnTurnFinish = false;
    private readonly maxPendingCommands: number;
    private readonly createAttachmentId: () => string;
    private readonly unattendedAnswers: UnattendedAnswers | undefined;

    constructor(
        id: string,
        workspace: string,
        private readonly options: ResidentAgentOptions = {},
    ) {
        this.id = nonEmpty(id, "agent ID");
        this.workspace = nonEmpty(workspace, "agent workspace");
        this.maxPendingCommands = positiveInteger(
            options.maxPendingCommands ?? 1_024,
            "maximum pending commands",
        );
        this.createAttachmentId = options.createAttachmentId ?? randomUUID;
        // Notices recorded before this host loaded the session reach clients through history alone.
        for (const notice of options.unreadStopNotices?.() ?? []) this.shownStopNotices.add(notice.deliveryId);
        this.unattendedAnswers = options.unattended === undefined
            ? undefined
            : new UnattendedAnswers(options.unattended, (requestId, response) => this.answerUnattended(requestId, response));
        this.engine = {
            send: (update): void => this.broadcast(update),
            receive: (signal): Promise<EngineCommand> => {
                // No isClosed guard: the abort buffered by close must still be delivered.
                return this.inbound.receive(signal).then(async (queued) => {
                    if (queued.countsTowardLimit) {
                        this.pendingCommandCount -= 1;
                    }
                    if (queued.command.type === "prompt") {
                        this.pendingPromptCommands -= 1;
                        const { outputSchema, ...prompt } = queued.command as typeof queued.command & HostPromptCommand;
                        if (!this.routerHalted) {
                            this.unstartedPrompts += 1;
                            const { content, forwarded, requestId } = prompt;
                            this.requestIds.recordPrompt({
                                content,
                                ...(forwarded === undefined ? {} : { forwarded: forwarded.content }),
                                ...(requestId === undefined ? {} : { requestId }),
                                ...(outputSchema === undefined ? {} : { outputSchema }),
                            });
                        }
                        return prompt;
                    }
                    if (queued.command.type === "trigger_delivery_turn") {
                        this.deliveryTurnQueued = false;
                        this.outstandingDeliveryWakes += 1;
                    }
                    if (this.options.prepareModelCatalog !== undefined && (
                        queued.command.type === "get_model_settings"
                        || queued.command.type === "update_model_settings"
                        || queued.command.type === "update_session_model_settings"
                        || queued.command.type === "catalog_refresh"
                        || queued.command.type === "pool_add"
                        || queued.command.type === "pool_remove"
                        || queued.command.type === "pool_name"
                        || queued.command.type === "pool_move"
                    )) {
                        await this.options.prepareModelCatalog();
                    }
                    return queued.command;
                });
            },
        };
    }

    /** Called for each engine event before the update that event encodes reaches `broadcast`. */
    observeEngineEvent(event: EngineEvent): void {
        this.engineFacts.observe(event);
        if (event.type === "delivery_turn_started") this.requestIds.deliveryTurnStarted();
    }

    /** Limits bound a client that can fall behind; in-process readers pass none. */
    attach(
        afterSequence?: number,
        limits?: AttachmentQueueLimits,
        filter?: AttachmentFilter,
        tools?: AttachmentTools,
    ): AgentAttachment {
        if (this.isClosed) {
            throw new ResidentAgentClosedError();
        }
        if (afterSequence !== undefined
            && (!Number.isSafeInteger(afterSequence)
                || afterSequence < 0
                || afterSequence > this.lastSequence)) {
            throw new Error("Agent replay cursor is unavailable");
        }

        const outgoing = new AttachmentUpdateQueue(limits, filter);
        const attachmentId = nonEmpty(
            this.createAttachmentId(),
            "attachment ID",
        );
        if (this.issuedAttachmentIds.has(attachmentId)) {
            throw new Error(`Attachment ID ${attachmentId} was already issued`);
        }
        let attached = true;
        this.issuedAttachmentIds.add(attachmentId);
        this.attachments.set(attachmentId, outgoing);
        if (tools?.definitions.length) this.attachmentTools.set(attachmentId, tools);
        this.notifyAttachmentChanged(true);
        if (afterSequence === undefined || afterSequence <= this.checkpoint.seq) {
            const status = this.reportedStatus;
            outgoing.push(status === "idle"
                ? this.checkpoint
                : { ...this.checkpoint, status }, { counted: false });
        }
        for (const update of this.updatesAfterCheckpoint) {
            if (afterSequence === undefined
                || !("seq" in update)
                || update.seq > afterSequence) {
                outgoing.push(
                    outgoing.hidesReasoning && update.type === "assistant_thinking"
                        ? update
                        : clone(update),
                    { counted: false },
                );
            }
        }
        outgoing.flushReasoning();
        if (this.terminalFailure !== undefined) {
            outgoing.fail(new ResidentAgentClosedError());
        }

        return {
            send: (command): void => {
                if (!attached) {
                    throw new AgentDetachedError();
                }
                if (this.isClosed || this.terminalFailure !== undefined) {
                    throw new ResidentAgentClosedError();
                }
                const refusal = this.options.turnStartRefusal?.() ?? (typeof this.options.clientPromptRefusal === "function"
                    ? this.options.clientPromptRefusal() : this.options.clientPromptRefusal)
                    ?? outputSchemaRefusal(command, filter);
                if (command.type === "prompt" && refusal !== undefined) {
                    outgoing.push({
                        type: "prompt_rejected",
                        reason: refusal,
                        ...(command.requestId === undefined ? {} : { requestId: command.requestId }),
                    });
                    return;
                }
                if (command.type === "prompt" || command.type === "invoke_skill") {
                    this.options.onClientPrompt?.();
                }
                if (command.type === "release_queued_prompts") {
                    this.options.onClientRelease?.();
                }
                if (command.type === "abort") {
                    this.options.onClientStop?.();
                }
                if (command.type === "attach_image") {
                    void this.attachImage(
                        attachmentId,
                        command.requestId,
                        command.path,
                        command.sourcePath,
                    );
                    return;
                }
                if (this.pendingCommandCount >= this.maxPendingCommands) {
                    throw new AgentCommandQueueFullError();
                }
                this.pendingCommandCount += 1;
                if (command.type === "prompt") this.pendingPromptCommands += 1;
                try {
                    this.inbound.push({
                        command: command.type === "prompt" || command.type === "invoke_skill"
                            ? { ...clone(command), toolOwner: this.attachmentTools.has(attachmentId) ? attachmentId : undefined }
                            : isTimelineCommand(command)
                            ? {
                                type: "owned_timeline_command",
                                ownerId: attachmentId,
                                command: clone(command),
                            }
                            : isSessionFolderCommand(command)
                                ? {
                                    type: "owned_session_folder_command",
                                    ownerId: attachmentId,
                                    command: clone(command),
                                }
                            : command.type === "update_session_name"
                                ? {
                                    type: "owned_session_name_command",
                                    ownerId: attachmentId,
                                    command: clone(command),
                                }
                            : command.type === "oneshot"
                                ? {
                                    type: "owned_oneshot_command",
                                    ownerId: attachmentId,
                                    command: clone(command),
                                }
                            : clone(command),
                        countsTowardLimit: true,
                    });
                } catch (error) {
                    this.pendingCommandCount -= 1;
                    if (command.type === "prompt") this.pendingPromptCommands -= 1;
                    throw error;
                }
            },
            receive: (signal): Promise<AgentUpdate> => {
                if (!attached) {
                    return Promise.reject(new AgentDetachedError());
                }
                return outgoing.receive(signal);
            },
            receivePending: (signal): Promise<PendingAttachmentUpdate> => {
                if (!attached) return Promise.reject(new AgentDetachedError());
                return outgoing.receivePending(signal);
            },
            detach: (): void => {
                if (!attached) {
                    return;
                }
                attached = false;
                this.attachments.delete(attachmentId);
                this.attachmentTools.delete(attachmentId);
                if (this.attachments.size === 0) this.unheldAt = Date.now();
                this.notifyAttachmentChanged(this.attachments.size > 0);
                this.abortImageAttachments(attachmentId);
                outgoing.fail(new AgentDetachedError(), {
                    discardBuffered: true,
                });
                if (!this.isClosed && this.terminalFailure === undefined) {
                    this.inbound.push({
                        command: {
                            type: "timeline_owner_detached",
                            ownerId: attachmentId,
                        },
                        countsTowardLimit: false,
                    });
                }
            },
        };
    }

    sendTimelineReply(
        ownerId: string,
        reply: TimelineReplyUpdate,
    ): void {
        const outgoing = this.attachments.get(ownerId);
        if (outgoing !== undefined && !this.isClosed) {
            outgoing.push(clone(reply));
        }
    }

    sendOneshotReply(
        ownerId: string,
        reply: OneshotResultUpdate | OneshotRejectedUpdate,
    ): void {
        const outgoing = this.attachments.get(ownerId);
        if (outgoing !== undefined && !this.isClosed) {
            outgoing.push(clone(reply));
        }
    }

    sendSessionNameReply(
        ownerId: string,
        reply: SessionNameReplyUpdate,
    ): void {
        const outgoing = this.attachments.get(ownerId);
        if (outgoing !== undefined && !this.isClosed) {
            outgoing.push(clone(reply));
        }
    }

    sendSessionFolderReply(ownerId: string, reply: SessionFolderReplyUpdate): void {
        const outgoing = this.attachments.get(ownerId);
        if (outgoing !== undefined && !this.isClosed) outgoing.push(clone(reply));
    }

    // For prompts written by the program. A user's own prompt arrives through an attachment.
    sendPrompt(
        content: string,
        releaseHeld = false,
        forwarded?: ForwardedPrompt,
        sourceAgentId?: string,
        brief?: ThreadBrief,
        approvalUserText?: string,
    ): void {
        if (this.isClosed || this.terminalFailure !== undefined) {
            throw new ResidentAgentClosedError();
        }
        const blocked = this.options.turnStartRefusal?.();
        if (blocked !== undefined) {
            throw new SessionBlockedError(blocked);
        }
        if (this.options.turnsHeld?.() === true) {
            throw new ResidentAgentTurnsHeldError();
        }
        if (this.options.stopHold?.() !== undefined) {
            throw new SessionStoppedError();
        }
        if (this.pendingCommandCount >= this.maxPendingCommands) {
            throw new AgentCommandQueueFullError();
        }
        this.pendingCommandCount += 1;
        this.pendingPromptCommands += 1;
        try {
            this.inbound.push({
                command: {
                    type: "prompt",
                    content,
                    ...(forwarded === undefined
                        ? {}
                        : { forwarded: { ...forwarded } }),
                    ...(sourceAgentId === undefined ? {} : { sourceAgentId }),
                    ...(approvalUserText === undefined ? {} : { approvalUserText }),
                    ...(brief === undefined ? {} : { brief: { ...brief } }),
                    byProgram: true,
                },
                countsTowardLimit: true,
            });
            if (releaseHeld) {
                this.inbound.push({
                    command: { type: "release_queued_prompts", mode: "all", ifHeld: true, byProgram: true },
                    countsTowardLimit: false,
                });
            }
        } catch (error) {
            this.pendingCommandCount -= 1;
            this.pendingPromptCommands -= 1;
            throw error;
        }
    }

    requestModelSettings(): void {
        if (this.isClosed || this.terminalFailure !== undefined) return;
        this.inbound.push({
            command: { type: "get_model_settings", requestId: randomUUID() },
            countsTowardLimit: false,
        });
    }

    // Persisted by the engine, which then pushes history to attached clients.
    appendHarnessMessage(text: string, tone: "primary" | "soft" | "error"): void {
        if (this.isClosed || this.terminalFailure !== undefined) return;
        this.inbound.push({
            command: { type: "append_harness_message", text, tone },
            countsTowardLimit: false,
        });
    }

    triggerDeliveryTurn(): void {
        if (this.isClosed || this.terminalFailure !== undefined) {
            throw new ResidentAgentClosedError();
        }
        // The deliveries stay in the store: a blocked session does not wake for them, and a held one is woken by the next host.
        const hold = this.options.stopHold?.();
        if (
            this.options.turnStartRefusal?.() !== undefined
            || this.options.turnsHeld?.() === true
            || hold === "held"
        ) {
            return;
        }
        // A wake sent before a stop may still be unread, and is then dropped; this one must still go.
        if (this.deliveryTurnQueued && hold !== "restarting") {
            return;
        }
        this.deliveryTurnQueued = true;
        try {
            this.inbound.push({
                command: { type: "trigger_delivery_turn", ...(hold === "restarting" ? { afterStop: true } : {}) },
                countsTowardLimit: false,
            });
        } catch (error) {
            this.deliveryTurnQueued = false;
            throw error;
        }
    }

    // The router dropped its queued prompts and wakes on halt, so none of them is still outstanding.
    noteRouterHalted(clearsOnTurnFinish: boolean): void {
        if (this.routerHalted) {
            // A block over a cut must hold until released, so only a cut-and-cut keeps the turn-finish release.
            this.haltClearsOnTurnFinish = this.haltClearsOnTurnFinish && clearsOnTurnFinish;
            return;
        }
        this.routerHalted = true;
        this.haltClearsOnTurnFinish = clearsOnTurnFinish;
        this.unstartedPrompts = 0;
        this.requestIds.clearPending();
        this.outstandingDeliveryWakes = 0;
        this.deliveryTurnQueued = false;
        this.notifyRunStateChanged();
    }

    noteRouterCleared(): void {
        this.routerHalted = false;
        this.haltClearsOnTurnFinish = false;
    }

    deliveryTurnDiscarded(): void {
        if (this.outstandingDeliveryWakes > 0) {
            this.outstandingDeliveryWakes -= 1;
            if (this.outstandingDeliveryWakes === 0) {
                this.notifyRunStateChanged();
            }
        }
    }

    private async attachImage(
        ownerId: string,
        requestId: string,
        path: string,
        sourcePath: string | undefined,
    ): Promise<void> {
        const outgoing = this.attachments.get(ownerId);
        if (outgoing === undefined || this.isClosed) return;
        const controller = new AbortController();
        const tasks = this.imageAttachmentTasks.get(ownerId) ?? new Set();
        tasks.add(controller);
        this.imageAttachmentTasks.set(ownerId, tasks);
        try {
            const attachment = await this.options.attachImage?.(
                path,
                controller.signal,
                sourcePath,
            );
            if (attachment === undefined) {
                throw new Error("Image attachments are unavailable");
            }
            if (this.attachments.get(ownerId) === outgoing && !this.isClosed) {
                outgoing.push({
                    type: "image_attached",
                    requestId,
                    attachment: clone(attachment),
                });
            }
        } catch (error) {
            if (this.attachments.get(ownerId) === outgoing && !this.isClosed) {
                outgoing.push({
                    type: "image_attachment_rejected",
                    requestId,
                    error: error instanceof Error ? error.message : String(error),
                });
            }
        } finally {
            tasks.delete(controller);
            if (tasks.size === 0) this.imageAttachmentTasks.delete(ownerId);
        }
    }

    private abortImageAttachments(ownerId: string): void {
        for (const controller of this.imageAttachmentTasks.get(ownerId) ?? []) {
            controller.abort();
        }
        this.imageAttachmentTasks.delete(ownerId);
    }

    close(): void {
        this.closeWithError(new ResidentAgentClosedError(), true);
    }

    private answerUnattended(requestId: string, response: UiResponse): void {
        if (this.isClosed || this.terminalFailure !== undefined) return;
        this.inbound.push({
            command: { type: "ui_response", requestId, response },
            countsTowardLimit: false,
        });
    }

    // Cancels the running turn only; queued prompts stay queued.
    abort(): void {
        if (this.isClosed || this.terminalFailure !== undefined) return;
        this.inbound.push({
            command: { type: "abort" },
            countsTowardLimit: false,
        });
    }

    fail(failureId: string, detail: string): void {
        if (this.isClosed || this.terminalFailure !== undefined) {
            return;
        }
        const failure = {
            type: "agent_failed",
            failureId: nonEmpty(failureId, "failure ID"),
            detail: nonEmpty(detail, "failure detail"),
            seq: this.lastSequence + 1,
        } as const;
        this.broadcast(failure);
        this.unattendedAnswers?.clear();
        this.options.limits?.endTurn();
        this.terminalFailure = failure;
        this.notifyRunStateChanged();
        const error = new ResidentAgentClosedError();
        this.pendingCommandCount = 0;
        this.inbound.fail(error, { discardBuffered: true });
        for (const outgoing of this.attachments.values()) {
            outgoing.fail(error);
        }
    }

    restoreFailure(
        history: HistoryUpdate,
        failureId: string,
        detail: string,
    ): void {
        if (this.isClosed || this.terminalFailure !== undefined) {
            throw new ResidentAgentClosedError();
        }
        this.checkpoint = this.withUnreadStopNotices(cloneHistory(this.latestPage(history)));
        this.updatesAfterCheckpoint = [];
        this.lastSequence = history.seq;
        this.fail(failureId, detail);
    }

    private closeWithError(error: Error, discardBuffered: boolean): void {
        if (this.isClosed) {
            return;
        }
        // Clear before pushing: a detach just before close can leave the engine not waiting, so the abort is buffered.
        this.inbound.clear();
        if (this.terminalFailure === undefined) {
            this.inbound.push({
                command: { type: "abort" },
                countsTowardLimit: false,
            });
        }
        this.isClosed = true;
        this.unattendedAnswers?.clear();
        this.options.limits?.endTurn();
        this.pendingCommandCount = 0;
        this.inbound.fail(error);
        for (const outgoing of this.attachments.values()) {
            outgoing.fail(error, { discardBuffered });
        }
        this.attachments.clear();
        this.unheldAt = Date.now();
        this.attachmentTools.clear();
        this.notifyAttachmentChanged(false);
        for (const ownerId of this.imageAttachmentTasks.keys()) {
            this.abortImageAttachments(ownerId);
        }
        this.notifyRunStateChanged();
    }

    private broadcast(update: AgentUpdate): void {
        if (update.type === "model_settings" && this.options.modelCatalogFacts !== undefined) {
            update = { ...update, settings: {
                ...update.settings,
                ...this.options.modelCatalogFacts(),
                ...(update.settings.model === "" ? { selectionCleared: true } : {}),
            } };
        }
        if (this.isClosed || this.terminalFailure !== undefined) {
            throw new ResidentAgentClosedError();
        }
        if (isTimelineReplyUpdate(update)) {
            throw new Error("Timeline replies must target one attachment");
        }
        if (isSessionFolderReplyUpdate(update)) {
            throw new Error("Session folder replies must target one attachment");
        }
        if (isSessionNameReplyUpdate(update)) {
            throw new Error("Session name replies must target one attachment");
        }
        if (isOneshotReplyUpdate(update)) {
            throw new Error("Oneshot replies must target one attachment");
        }
        if (
            update.type === "image_attached"
            || update.type === "image_attachment_rejected"
        ) {
            throw new Error("Image attachment replies must target one attachment");
        }
        if (update.type === "prompt_rejected") {
            throw new Error("Prompt refusals must target one attachment");
        }
        if (update.type === "assistant_thinking_progress") {
            throw new Error("Reasoning progress is produced for one attachment");
        }
        if (!Number.isSafeInteger(update.seq) || update.seq < 0) {
            throw new Error(
                "Invalid resident update sequence: expected a non-negative safe integer",
            );
        }
        const expectedSequence = update.type === "history"
            ? this.lastSequence
            : this.lastSequence + 1;
        if (update.seq !== expectedSequence) {
            throw new Error(
                `Invalid resident update sequence: expected ${expectedSequence}, received ${update.seq}`,
            );
        }
        // A history is cut to its latest page before the copy, so the full history is never retained.
        let snapshot = update.type === "history"
            ? cloneHistory(this.latestPage(update))
            : clone(update);
        if (snapshot.type !== "history") snapshot = this.engineFacts.annotate(snapshot) as typeof snapshot;
        if (snapshot.type === "task_notification" && this.options.deliveryAgentName !== undefined) {
            // agentName is host-added; the engine types do not declare it.
            const agentName = this.options.deliveryAgentName(snapshot.deliveryId);
            if (agentName !== undefined) snapshot = { ...snapshot, agentName } as unknown as typeof snapshot;
        }
        if (snapshot.type === "ui_request" && this.unattendedAnswers !== undefined) {
            // timeoutMs is host-added; the engine types do not declare it.
            snapshot = { ...snapshot, timeoutMs: this.unattendedAnswers.waitMs(snapshot.request) } as unknown as typeof snapshot;
        }
        if (snapshot.type === "turn_finished") {
            const schema = this.requestIds.outputSchema;
            const { finalText } = snapshot as HostTurnFinishedUpdate;
            const result = schema === undefined || snapshot.outcome !== undefined ? {} : readOutput(schema, finalText);
            snapshot = { ...snapshot, ...this.requestIds.finishTurn(), ...result };
            const { limits } = this.options;
            // limits is host-added; the engine types do not declare it.
            if (limits !== undefined) snapshot = { ...snapshot, limits: limits.facts() } as unknown as typeof snapshot;
        } else if (snapshot.type === "user_prompt") {
            this.requestIds.userPrompt(snapshot.content, snapshot.forwarded_from !== undefined);
        } else if (snapshot.type === "prompt_admission" && snapshot.status === "rejected") {
            this.requestIds.rejectPrompt(snapshot.requestId);
        } else if (snapshot.type === "prompt_withdrawn") {
            this.requestIds.withdrawPrompt(snapshot.requestId);
        } else if (snapshot.type === "notice" && snapshot.key === "queue_save_failed") {
            this.requestIds.saveFailed();
        } else if (snapshot.type === "agent_failed") {
            this.requestIds.reset();
        }
        this.lastSequence = snapshot.seq;
        if (snapshot.type === "task_notification" && this.isUnreadStopNotice(snapshot.deliveryId)) {
            this.shownStopNotices.add(snapshot.deliveryId);
        }
        if (snapshot.type === "user_prompt"
            || (snapshot.type === "status" && snapshot.state === "working")) {
            const { unsentPrompts: _unsentPrompts, ...checkpoint } = this.checkpoint;
            this.checkpoint = checkpoint;
        }
        if (snapshot.type === "context") {
            this.lastContext = snapshot.measurement;
        }
        const previousStatus = this.currentStatus;
        let pendingPromptChanged = false;
        if (snapshot.type === "prompt_queue") this.queuedPromptCount = snapshot.queue.prompts.length;
        if ((snapshot.type === "prompt_admission" && snapshot.status === "rejected")
            || snapshot.type === "prompt_withdrawn"
            || (snapshot.type === "notice" && snapshot.key === "queue_save_failed")) {
            if (this.unstartedPrompts > 0) {
                this.unstartedPrompts -= 1;
                pendingPromptChanged = true;
            }
        }
        if (snapshot.type === "status") {
            this.currentStatus = snapshot.state;
            if (snapshot.state === "working") {
                // The start settles the one wake it was claimed for; a later wake stays outstanding.
                if (this.outstandingDeliveryWakes > 0) {
                    this.outstandingDeliveryWakes -= 1;
                }
                this.startedTurnActive = true;
            }
        } else if (snapshot.type === "user_prompt") {
            if (this.unstartedPrompts > 0) {
                this.unstartedPrompts -= 1;
            }
            this.startedTurnActive = true;
            this.currentStatus = "working";
        } else if (snapshot.type === "ui_request") {
            if (
                snapshot.request.type === "user_question"
                && snapshot.request.outOfBand === true
            ) {
                this.outOfBandRequests.add(snapshot.requestId);
            } else {
                this.currentStatus = "waiting";
            }
            this.openRequests.set(snapshot.requestId, snapshot.request);
        } else if (snapshot.type === "ui_request_closed") {
            const outOfBand = this.outOfBandRequests.delete(snapshot.requestId);
            if (!outOfBand) {
                this.currentStatus = "working";
            }
            this.openRequests.delete(snapshot.requestId);
        } else if (snapshot.type === "tool_started") {
            this.currentTool = snapshot.tool;
            this.lastTool = { name: snapshot.tool, at: Date.now() };
        } else if (snapshot.type === "tool_finished") {
            this.currentTool = undefined;
        } else if (snapshot.type === "turn_finished") {
            this.currentStatus = "idle";
            this.currentTool = undefined;
            // A finished turn cannot still be waiting on a turn request. Out-of-band questions are not tied to a turn and stay open until closed.
            for (const requestId of [...this.openRequests.keys()]) {
                if (!this.outOfBandRequests.has(requestId)) {
                    this.openRequests.delete(requestId);
                }
            }
            // A turn that ends without announcing its start is a prompt, or a wake whose images failed to load. With both outstanding the prompt is assumed.
            if (this.startedTurnActive) {
                this.startedTurnActive = false;
            } else if (this.unstartedPrompts > 0) {
                this.unstartedPrompts -= 1;
            } else if (this.outstandingDeliveryWakes > 0) {
                this.outstandingDeliveryWakes -= 1;
            }
            if (this.haltClearsOnTurnFinish) {
                this.noteRouterCleared();
            }
        } else if (snapshot.type === "agent_failed") {
            this.currentStatus = "idle";
            this.currentTool = undefined;
            this.openRequests.clear();
            this.outOfBandRequests.clear();
            this.unstartedPrompts = 0;
            this.outstandingDeliveryWakes = 0;
            this.startedTurnActive = false;
        }
        if (snapshot.type === "status" && snapshot.state === "working" || snapshot.type === "user_prompt") {
            if (this.turnStartedAt === undefined) {
                this.turnStartedAt = Date.now();
                this.options.onSessionUsed?.();
                this.options.limits?.startTurn((reason) => this.options.onTurnDeadline?.(reason));
            }
        }
        if (snapshot.type === "turn_finished" || snapshot.type === "agent_failed"
            || (snapshot.type === "status" && snapshot.state === "idle")) {
            this.turnStartedAt = undefined;
            this.options.limits?.endTurn();
        }
        if (this.currentStatus === "waiting" && previousStatus !== "waiting") {
            this.waitingStartedAt = Date.now();
        } else if (this.currentStatus !== "waiting") {
            this.waitingStartedAt = undefined;
        }
        if (snapshot.type === "history") {
            if (snapshot.context?.projection !== undefined) {
                this.lastContext = snapshot.context;
            }
            this.checkpoint = this.withUnreadStopNotices(withLastContextRecipe(snapshot, this.lastContext));
            if (this.checkpoint.context !== undefined) this.lastContext = this.checkpoint.context;
            this.updatesAfterCheckpoint = [];
        } else {
            this.updatesAfterCheckpoint.push(snapshot);
        }
        const outgoingUpdate = snapshot.type === "history"
            ? this.checkpoint
            : snapshot;
        for (const outgoing of this.attachments.values()) {
            if (outgoingUpdate.type === "history") {
                // History is read-only on the way out; every attachment shares one page.
                outgoing.push(outgoingUpdate);
            } else if (outgoingUpdate.type === "assistant_thinking" && outgoing.hidesReasoning) {
                // Only its length is read, so the copy is skipped.
                outgoing.push(outgoingUpdate);
            } else {
                outgoing.push(clone(outgoingUpdate));
            }
        }
        if (this.unattendedAnswers !== undefined) {
            if (snapshot.type === "ui_request") this.unattendedAnswers.open(snapshot.requestId, snapshot.request);
            else if (snapshot.type === "ui_request_closed") this.unattendedAnswers.close(snapshot.requestId);
        }
        if (
            (this.currentStatus !== previousStatus || pendingPromptChanged
                || this.reportedStatus !== this.notifiedStatus)
            && snapshot.type !== "agent_failed"
        ) {
            this.notifyRunStateChanged();
        }
        this.notifiedStatus = this.reportedStatus;
        if (snapshot.type === "turn_finished") {
            try {
                this.options.onTurnFinished?.(clone(snapshot));
            } catch {
                // A listener that throws must not break the update it observed.
            }
        }
        if (snapshot.type === "compaction" && snapshot.phase === "started") {
            try {
                this.options.onCompactionStarted?.(clone(snapshot));
            } catch {
                // A listener that throws must not break the update it observed.
            }
        }
        if (SESSION_FACT_UPDATES.has(snapshot.type)) {
            try {
                this.options.onSessionFactsChanged?.(snapshot);
            } catch {
                // A listener that throws must not break the update it observed.
            }
        }
    }

    async sessionOverview(request: OverviewRequest): Promise<OverviewData | undefined> {
        return this.options.overviewSource?.(request);
    }

    async readImageAttachment(attachmentId: string): Promise<ImageReadResult> {
        return await this.options.readImage?.(attachmentId) ?? { kind: "unavailable" };
    }

    async historyPage(before: string, around?: string): Promise<HistoryPageResult> {
        if (around !== undefined && around.length > 0) {
            const fromCheckpoint = historyPageAroundFromEntries(this.checkpoint.entries, around);
            if (fromCheckpoint.kind === "page" || this.options.historyPageAroundSource === undefined) {
                return fromCheckpoint;
            }
            return this.options.historyPageAroundSource(around);
        }
        const fromCheckpoint = historyPageFromEntries(
            this.checkpoint.entries,
            before,
        );
        // The checkpoint is only the latest page: a page that reaches its start may stop short of older history.
        if (
            fromCheckpoint.kind === "page_too_large"
            || (fromCheckpoint.kind === "page"
                && (fromCheckpoint.page.hasMore || this.checkpoint.page?.hasMore !== true))
        ) {
            return fromCheckpoint;
        }
        if (this.options.historyPageSource === undefined) {
            return fromCheckpoint;
        }
        return this.options.historyPageSource(before);
    }

    private latestPage(history: HistoryUpdate): HistoryUpdate {
        const tail = pagedTail(history);
        if (tail.page?.hasMore === true || tail.entries.length !== history.entries.length) {
            return tail;
        }
        const first = tail.entries.find((entry) => entry.id?.includes("#") === true)?.id;
        if (first === undefined || this.options.olderHistoryOnDisk?.() !== true) {
            return tail;
        }
        return { ...tail, page: { ...tail.page!, hasMore: true, olderBefore: first } };
    }

    private isUnreadStopNotice(deliveryId: string): boolean {
        return this.options.unreadStopNotices?.().some((notice) => notice.deliveryId === deliveryId) === true;
    }

    // A history replaces a client's transcript, so it has to carry the notices the client was shown.
    // One recorded but not yet announced is left to its own update, or it would show twice.
    private withUnreadStopNotices(history: HistoryUpdate): HistoryUpdate {
        const shown = this.options.unreadStopNotices?.()
            .filter((notice) => this.shownStopNotices.has(notice.deliveryId)) ?? [];
        return shown.length === 0 ? history : { ...history, entries: [...history.entries, ...shown] };
    }

    private notifyRunStateChanged(): void {
        try {
            this.options.onRunStateChanged?.();
        } catch {
            // A listener that throws must not break the update it observed.
        }
    }

    get sessionPath(): string | undefined {
        return this.options.sessionPath;
    }

    get closed(): boolean {
        return this.isClosed;
    }

    get failed(): boolean {
        return this.terminalFailure !== undefined;
    }

    get sequence(): number {
        return this.lastSequence;
    }

    get status(): AgentStatus {
        return this.currentStatus;
    }

    // What readers are shown: a prompt that will start a turn on its own counts as working before the turn reports it.
    // Host policy reads status instead, so a halt or a stop wait sees the turn state alone.
    get reportedStatus(): AgentStatus {
        if (this.currentStatus !== "idle") return this.currentStatus;
        return this.unstartedPrompts > this.queuedPromptCount ? "working" : "idle";
    }

    get pendingRequests(): readonly UiRequest[] {
        return [...this.openRequests.values()];
    }

    pendingRequest(requestId: string): UiRequest | undefined {
        return this.openRequests.get(requestId);
    }

    pendingRequestPage(offset: number, limit: number): {
        readonly requests: readonly { readonly id: string; readonly type: UiRequest["type"] }[];
        readonly nextOffset: number | null;
    } {
        const requests: { id: string; type: UiRequest["type"] }[] = [];
        let index = 0;
        for (const [id, request] of this.openRequests) {
            if (index++ < offset) continue;
            if (requests.length === limit) return { requests, nextOffset: offset + limit };
            requests.push({ id, type: request.type });
        }
        return { requests, nextOffset: null };
    }

    /** The oldest open request that holds the turn; out-of-band questions do not. */
    get waitingRequest(): UiRequest | undefined {
        for (const [requestId, request] of this.openRequests) {
            if (!this.outOfBandRequests.has(requestId)) {
                return request;
            }
        }
        return undefined;
    }

    get context(): ContextMeasurement | undefined {
        return this.lastContext;
    }

    /** The session's current tool and delegation catalogs, read only when the context report asks. */
    setContextInventorySource(source: () => ContextInventory | undefined | Promise<ContextInventory | undefined>): void {
        this.contextInventorySource = source;
    }

    get contextReportSource(): { readonly measurement: ContextMeasurement; readonly sequence: number; readonly inventory?: () => ContextInventory | undefined | Promise<ContextInventory | undefined> } | undefined {
        return this.lastContext === undefined ? undefined : {
            measurement: this.lastContext, sequence: this.lastSequence,
            ...(this.contextInventorySource === undefined ? {} : { inventory: this.contextInventorySource }),
        };
    }

    get workRowFacts(): WorkRowFacts {
        const context = this.lastContext;
        return {
            ...(this.turnStartedAt === undefined || this.currentStatus === "idle" ? {} : { turn_started_at: this.turnStartedAt }),
            ...(this.waitingStartedAt === undefined ? {} : { waiting_started_at: this.waitingStartedAt }),
            ...(this.lastTool === undefined ? {} : { last_tool: { ...this.lastTool } }),
            ...(context === undefined ? {} : {
                context: {
                    used: context.tokens,
                    ...(context.capacity === undefined ? {} : { window: context.capacity }),
                },
            }),
        };
    }

    get activeTool(): string | undefined {
        return this.currentTool;
    }

    interactiveOpened(): void {
        this.options.onSessionUsed?.();
    }

    get unheldSince(): number {
        return this.unheldAt;
    }

    get attached(): boolean {
        return this.attachments.size > 0;
    }

    hasReplayNotice(key: string, text: string): boolean {
        return this.updatesAfterCheckpoint.some((update) =>
            update.type === "notice" && update.key === key && update.text === text);
    }

    onAttachmentChanged(listener: (attached: boolean) => void): () => void {
        this.attachmentListeners.add(listener);
        return () => this.attachmentListeners.delete(listener);
    }

    idleForShutdown(): boolean {
        return this.idleForReplacement()
            && this.attachments.size === 0;
    }

    hasPendingTurn(): boolean {
        return (this.pendingPromptCommands > 0 && !this.routerHalted)
            || this.currentStatus !== "idle"
            || this.unstartedPrompts > 0
            || this.outstandingDeliveryWakes > 0
            || this.deliveryTurnQueued;
    }

    idleForReplacement(): boolean {
        return this.isClosed || this.terminalFailure !== undefined || (
            this.currentStatus === "idle"
            && this.unstartedPrompts === 0
            && this.outstandingDeliveryWakes === 0
            && !this.deliveryTurnQueued
            && this.pendingCommandCount === 0
        );
    }

    private notifyAttachmentChanged(attached: boolean): void {
        for (const listener of [...this.attachmentListeners]) {
            try {
                listener(attached);
            } catch {
                // Attachment bookkeeping must not change the session outcome.
            }
        }
    }
}

function outputSchemaRefusal(command: ClientCommand, filter: AttachmentFilter | undefined): string | undefined {
    const schema = command.type === "prompt" ? (command as HostPromptCommand).outputSchema : undefined;
    if (schema === undefined) return undefined;
    if (filter?.facts !== undefined && !filter.facts.outputSchema) {
        return `outputSchema needs the ${HOST_CAPABILITY_AGENT_OUTPUT_SCHEMA} capability`;
    }
    const problem = outputSchemaProblem(schema);
    return problem === undefined ? undefined : `outputSchema cannot be used: ${problem}`;
}

function clone<T>(value: T): T {
    return structuredClone(value);
}

function cloneHistory(history: HistoryUpdate): HistoryUpdate {
    const entries = history.entries.map((entry) => entry.kind === "tool_result"
        ? { ...entry, output: "" }
        : entry);
    const copied = clone({ ...history, entries });
    return { ...copied, entries: copied.entries.map((entry, index) => {
        const original = history.entries[index]!;
        return entry.kind === "tool_result" && original.kind === "tool_result"
            ? { ...entry, output: original.output }
            : entry;
    }) };
}

function pagedTail(history: HistoryUpdate): HistoryUpdate {
    const result = historyPageFromEntries(
        history.entries,
        undefined,
        { allowOversizedTail: true },
    );
    if (result.kind !== "page") {
        throw new Error("The history tail page could not be built");
    }
    return { ...history, entries: result.entries, page: result.page };
}

function withLastContextRecipe(
    history: HistoryUpdate,
    lastContext: ContextMeasurement | undefined,
): HistoryUpdate {
    if (lastContext?.projection === undefined) {
        return history;
    }
    if (history.context === undefined) {
        return { ...history, context: lastContext };
    }
    if (history.context.projection !== undefined) {
        return history;
    }
    return {
        ...history,
        context: {
            ...history.context,
            projection: scaleProjectionTo(
                lastContext.projection,
                history.context.tokens,
            ),
            ...(history.context.compaction === undefined
                && lastContext.compaction !== undefined
                ? { compaction: lastContext.compaction }
                : {}),
        },
    };
}

function nonEmpty(value: string, name: string): string {
    if (value.length === 0) {
        throw new Error(`${name} must not be empty`);
    }
    return value;
}

function positiveInteger(value: number, name: string): number {
    if (!Number.isSafeInteger(value) || value <= 0) {
        throw new Error(`${name} must be a positive integer`);
    }
    return value;
}
