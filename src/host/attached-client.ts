import { ImageReadRequests, type ImageAttachmentBytes } from "./image-read-requests.ts";
import { HOST_CAPABILITY_CLIENT_TOOLS } from "./capabilities.ts";
import type { ProvidedClientTool } from "./client-tool-wire.ts";
import { randomUUID } from "node:crypto";
import { isAbsolute } from "node:path";
import type {
    AgentUpdate,
    ClientCommand,
} from "../engine/protocol.ts";
import { AsyncQueue } from "../engine/async-queue.ts";
import {
    isExtensionCommandName,
    parseExtensionCommandResult,
    type ExtensionCommandDescriptor,
    type ExtensionCommandResult,
} from "../extensions/commands.ts";
import {
    parseAgentUpdateFrame,
    parseHistoryPagePayload,
} from "./agent-update-wire.ts";
import { TRASHING_REFUSAL } from "./agent-close-client.ts";
import { connectHost, type HostConnection } from "./connection.ts";
import { reportSkippedUpdate } from "./skipped-update-log.ts";
import {
    NO_BACKGROUND_AGENTS,
    type BackgroundAgentsSnapshot,
} from "./background-agents.ts";
import {
    parseWorkIndex,
    type WorkIndexSnapshot,
} from "./work-index.ts";
import {
    HOST_CAPABILITY_AGENT_ATTACHMENT_RELEASE,
    HOST_CAPABILITY_AGENT_ATTACH_RESUME,
    HOST_CAPABILITY_AGENT_BACKGROUND_COMMAND_COUNT,
    HOST_CAPABILITY_AGENT_HISTORY_PAGING,
    HOST_CAPABILITY_AGENT_IMAGE_READ,
    parseHostCapabilities,
} from "./capabilities.ts";
import {
    type AttachFailureReason,
    type AttachmentReleasePolicy,
    type HistoryPageFailedResponse,
    type HistoryPageResponse,
    type HostStopWaitEvent,
    type HostStopWaitResponse,
    parseBackgroundCommandCountResponse,
    parseHostStopWaitEvent,
} from "./protocol.ts";

const DEFAULT_MAX_PENDING_UPDATES = 1_024;
const MAX_PENDING_EXTENSION_REQUESTS = 16;
const MAX_PENDING_BACKGROUND_COMMAND_COUNTS = 4;
export interface AttachAgentOptions {
    readonly socketPath: string;
    readonly agentId: string;
    // Only the load test sets this; the default keeps the 64 MiB ceiling.
    readonly maxLineBytes?: number;
    readonly maxPendingUpdates?: number;
    readonly clientTools?: readonly ProvidedClientTool[];
    readonly requestedCapabilities?: readonly string[];
    readonly afterSequence?: number;
    readonly signal?: AbortSignal;
    readonly interactive?: boolean;
    readonly clientId?: string;
}

export interface AttachmentReleaseResult {
    readonly outcome: "detached" | "stopped";
    readonly remainingInteractiveClients: number;
    readonly sessionRetained?: boolean;
}

export interface AttachedAgentClient {
    readonly agentId: string;
    readonly workspace: string;
    readonly scratchDirectory?: string;
    /** Present when the attachment negotiated `agent.session-path.v1`. */
    readonly sessionId?: string;
    /** Absolute session file of a durable session, present with `sessionId` and absent for an ephemeral one. */
    readonly sessionPath?: string;
    readonly failed?: boolean;
    readonly lastSequence: number | undefined;
    readonly capabilities: readonly string[];
    supportsHostCapability(capability: string): boolean;
    readonly backgroundAgents: BackgroundAgentsSnapshot;
    onBackgroundAgents(
        listener: (agents: BackgroundAgentsSnapshot) => void,
    ): () => void;
    /** The machine-wide work inbox as the host last reported it, undefined until the first report and on any attachment that did not negotiate `work.index.v1`. */
    readonly workIndex: WorkIndexSnapshot | undefined;
    onWorkIndex(listener: (index: WorkIndexSnapshot) => void): () => void;
    // Undefined both before the first report and when the session has no title.
    readonly sessionTitle: string | undefined;
    onSessionTitle(listener: (title: string | undefined) => void): () => void;
    /** Hears a request to open a screen, as an id from the show target list. Only a client that negotiated a show capability gets one. */
    onSessionShow(listener: (target: string, confirm?: (opened: boolean) => void) => void): () => void;
    /** The open stop or update wait, undefined when none is open or the attachment did not negotiate `host.stop-wait.v1`. */
    readonly stopWait: HostStopWaitResponse | undefined;
    /** Stop, update and restart events as the host sends them. */
    onStopWait(listener: (event: HostStopWaitEvent) => void): () => void;
    /** True from a `host_lost` event until a `host_restored` event. */
    readonly hostLost: boolean;
    send(command: ClientCommand): Promise<void>;
    /**
     * Sends only when the attachment that will receive the command has negotiated the capability.
     * False means nothing was sent; use it where a reconnect must not deliver the command to an older host.
     */
    sendIfCapable?(command: ClientCommand, capability: string): Promise<boolean>;
    receive(signal?: AbortSignal): Promise<AgentUpdate>;
    requestHistoryPage(
        before: string,
        signal?: AbortSignal,
    ): Promise<HistoryPageResponse>;
    /**
     * Bytes of an image attached to this session. Rejects with `ImageReadRequestError`.
     * Check `supportsHostCapability("agent.image-read.v1")` first.
     */
    readImageAttachment(
        attachmentId: string,
        signal?: AbortSignal,
    ): Promise<ImageAttachmentBytes>;
    /** The attached agent's own live background command count, read from the process that serves it. */
    readBackgroundCommandCount(signal?: AbortSignal): Promise<number>;
    listExtensionCommands(): Promise<readonly ExtensionCommandDescriptor[]>;
    runExtensionCommand(
        command: string,
        argumentsText: string,
    ): Promise<ExtensionCommandResult>;
    release?(
        policy: AttachmentReleasePolicy,
    ): Promise<AttachmentReleaseResult>;
    detach(): Promise<void>;
    close(): void;
    readonly closed: boolean;
}

export type HistoryPageFailureReason = HistoryPageFailedResponse["reason"];

export class HistoryPageRequestError extends Error {
    constructor(readonly reason: HistoryPageFailureReason) {
        super(`History page request failed: ${reason}`);
        this.name = "HistoryPageRequestError";
    }
}

export class PromptRejectedError extends Error {
    constructor(readonly reason: string) {
        super(reason);
        this.name = "PromptRejectedError";
    }
}

interface PendingHistoryPage {
    readonly requestId: string;
    readonly before: string;
    readonly resolve: (response: HistoryPageResponse) => void;
    readonly reject: (error: Error) => void;
    readonly signal?: AbortSignal;
    onAbort(): void;
}

interface PendingBackgroundCommandCount {
    readonly resolve: (count: number) => void;
    readonly reject: (error: Error) => void;
    readonly signal?: AbortSignal;
    onAbort(): void;
}

export class ExtensionCommandError extends Error {
    constructor(
        message: string,
        readonly source: string,
        readonly reason:
            | "unavailable"
            | "handler_failed"
            | "timeout"
            | "cancelled"
            | "invalid_result",
    ) {
        super(message);
        this.name = "ExtensionCommandError";
    }
}

export class AgentAttachError extends Error {
    constructor(
        message: string,
        readonly reason?: AttachFailureReason,
        readonly reasonCode?: "provider_unavailable",
        readonly provider?: string,
    ) {
        super(message);
        this.name = "AgentAttachError";
    }
}

export class AgentLocationChangedError extends Error {
    constructor(readonly socketPath: string) {
        super("The session moved to another host socket");
        this.name = "AgentLocationChangedError";
    }
}

export class AttachmentReleaseError extends Error {
    constructor(
        message: string,
        readonly reason: "not_found" | "not_owned" | "failed" | "busy",
    ) {
        super(message);
        this.name = "AttachmentReleaseError";
    }
}

export async function attachAgent(
    options: AttachAgentOptions,
): Promise<AttachedAgentClient> {
    if (
        options.interactive === true
        && (options.clientId === undefined || options.clientId.length === 0)
    ) {
        throw new Error("Interactive attachment client ID is required");
    }
    const maxPendingUpdates = positiveInteger(
        options.maxPendingUpdates ?? DEFAULT_MAX_PENDING_UPDATES,
        "maximum pending agent updates",
    );
    // Attach is pages only: every attach asks for history paging.
    const requestedCapabilities = parseHostCapabilities([
        ...new Set([...(options.requestedCapabilities ?? []), ...(options.clientTools?.length ? [HOST_CAPABILITY_CLIENT_TOOLS] : []), HOST_CAPABILITY_AGENT_HISTORY_PAGING]),
    ]);
    if (requestedCapabilities === undefined) {
        throw new Error("Requested host capabilities are invalid");
    }
    if (options.afterSequence !== undefined
        && (!Number.isSafeInteger(options.afterSequence)
            || options.afterSequence < 0)) {
        throw new Error("Agent replay cursor is invalid");
    }
    const connection = await connectHost({
        socketPath: options.socketPath,
        ...(options.maxLineBytes === undefined
            ? {}
            : { maxLineBytes: options.maxLineBytes }),
        ...(options.signal === undefined ? {} : { signal: options.signal }),
    });
    // The signal also bounds the handshake: aborting closes the connection so its receive fails.
    const abortHandshake = (): void => connection.close();
    options.signal?.addEventListener("abort", abortHandshake, { once: true });
    try {
        options.signal?.throwIfAborted();
        await connection.send({
            type: "attach",
            agent_id: options.agentId,
            ...(options.clientTools?.length ? { client_tools: options.clientTools.map(({ definition, permissionInputs }) => ({ definition, permissionInputs })) } : {}),
            ...(options.interactive === true
                ? {
                    attachment_kind: "interactive" as const,
                    client_id: options.clientId,
                }
                : {}),
            ...(requestedCapabilities.length === 0
                ? {}
                : { requested_capabilities: requestedCapabilities }),
            ...(options.afterSequence === undefined
                ? {}
                : { after_seq: options.afterSequence }),
        });
        const response = await connection.receive();
        const record = asRecord(response);
        if (record?.type === "agent_location_changed") {
            if (typeof record.socket_path !== "string" || !isAbsolute(record.socket_path)) {
                throw new AgentAttachError(`Host returned an invalid attach response for ${options.agentId}`);
            }
            throw new AgentLocationChangedError(record.socket_path);
        }
        if (isAttachFailure(response, options.agentId)) {
            const providerUnavailable =
                response.unavailable_reason === "provider_unavailable"
                && typeof response.provider === "string"
                && response.provider.length > 0;
            throw new AgentAttachError(
                providerUnavailable
                    ? `Session provider "${response.provider}" is unavailable in this Vera build`
                    : `Could not attach to agent ${options.agentId}: ${response.reason}`,
                response.reason,
                providerUnavailable ? response.unavailable_reason : undefined,
                providerUnavailable ? response.provider : undefined,
            );
        }
        const backgroundAgents = isAttached(response, options.agentId)
            ? parseBackgroundAgents(response.background_agents)
            : undefined;
        const capabilities = isAttached(response, options.agentId)
            ? response.capabilities === undefined
                ? []
                : parseHostCapabilities(response.capabilities)
            : undefined;
        if (!isAttached(response, options.agentId)
            || backgroundAgents === undefined
            || capabilities === undefined
            || capabilities.some((capability) =>
                !requestedCapabilities.includes(capability)
            )
            || (options.afterSequence !== undefined
                && !capabilities.includes(HOST_CAPABILITY_AGENT_ATTACH_RESUME))) {
            throw new AgentAttachError(
                `Host returned an invalid attach response for ${options.agentId}`,
            );
        }
        return createAttachedClient(
            connection,
            response.agent_id,
            response.workspace,
            typeof response.scratch_directory === "string"
                && response.scratch_directory.length > 0
                ? response.scratch_directory
                : undefined,
            response.failed === true,
            backgroundAgents,
            capabilities,
            maxPendingUpdates,
            options.afterSequence,
            options.socketPath,
            options.clientTools ?? [],
            typeof response.session_id === "string" ? response.session_id : undefined,
            typeof response.session_path === "string" ? response.session_path : undefined,
        );
    } catch (error) {
        connection.close();
        throw error;
    } finally {
        options.signal?.removeEventListener("abort", abortHandshake);
    }
}

function createAttachedClient(
    connection: HostConnection,
    agentId: string,
    workspace: string,
    scratchDirectory: string | undefined,
    initiallyFailed: boolean,
    initialBackgroundAgents: BackgroundAgentsSnapshot,
    negotiatedCapabilities: readonly string[],
    maxPendingUpdates: number,
    initialSequence: number | undefined,
    socketPath: string,
    clientTools: readonly ProvidedClientTool[],
    sessionId: string | undefined,
    sessionPath: string | undefined,
): AttachedAgentClient {
    const updates = new AsyncQueue<AgentUpdate>();
    let backgroundAgents = initialBackgroundAgents;
    const backgroundAgentListeners = new Set<
        (agents: BackgroundAgentsSnapshot) => void
    >();
    let workIndex: WorkIndexSnapshot | undefined;
    const workIndexListeners = new Set<(index: WorkIndexSnapshot) => void>();
    let sessionTitle: string | undefined;
    let stopWait: HostStopWaitResponse | undefined;
    let hostLost = false;
    const stopWaitListeners = new Set<(event: HostStopWaitEvent) => void>();
    const sessionTitleListeners = new Set<
        (title: string | undefined) => void
    >();
    const sessionShowListeners = new Set<(target: string, confirm?: (opened: boolean) => void) => void>();
    let isClosed = false;
    let failed = initiallyFailed;
    let isDetaching = false;
    let detachPromise: Promise<void> | undefined;
    let releasePromise: Promise<AttachmentReleaseResult> | undefined;
    let resolveDetached: (() => void) | undefined;
    let rejectDetached: ((error: Error) => void) | undefined;
    let resolveReleased: ((result: AttachmentReleaseResult) => void) | undefined;
    let rejectReleased: ((error: Error) => void) | undefined;
    let pendingUpdateCount = 0;
    let resumeReading: (() => void) | undefined;
    let lastReadSequence = initialSequence;
    let lastDeliveredSequence = initialSequence;
    let awaitingFirstSequencedReplay = initialSequence !== undefined;
    let nextExtensionRequestId = 1;
    let nextHistoryPageRequestId = 1;
    let pendingHistoryPage: PendingHistoryPage | undefined;
    let nextBackgroundCommandCountRequestId = 1;
    const backgroundCommandCounts = new Map<string, PendingBackgroundCommandCount>();
    const imageReads = new ImageReadRequests();
    const promptAdmissions = new Map<string, {
        readonly resolve: () => void;
        readonly reject: (error: Error) => void;
    }>();
    const extensionRequests = new Map<string, {
        readonly kind: "list" | "run";
        readonly resolve: (value: unknown) => void;
        readonly reject: (error: Error) => void;
    }>();
    const detached = new Promise<void>((resolve, reject) => {
        resolveDetached = resolve;
        rejectDetached = reject;
    });
    void detached.catch(() => undefined);
    const released = new Promise<AttachmentReleaseResult>((resolve, reject) => {
        resolveReleased = resolve;
        rejectReleased = reject;
    });
    void released.catch(() => undefined);
    void readMessages();
    void connection.closedReason().then((error) => {
        failPromptAdmissions(error);
        failExtensionRequests(error);
        failHistoryPage(error);
        failBackgroundCommandCounts(error);
        imageReads.failAll(error);
        rejectDetached?.(error);
        rejectReleased?.(error);
    });

    return {
        agentId,
        workspace,
        ...(scratchDirectory === undefined ? {} : { scratchDirectory }),
        ...(sessionId === undefined ? {} : { sessionId }),
        ...(sessionPath === undefined ? {} : { sessionPath }),
        get failed(): boolean {
            return failed;
        },
        get lastSequence(): number | undefined {
            return lastDeliveredSequence;
        },
        capabilities: [...negotiatedCapabilities],
        supportsHostCapability(capability): boolean {
            return negotiatedCapabilities.includes(capability);
        },
        get backgroundAgents(): BackgroundAgentsSnapshot {
            return backgroundAgents;
        },
        onBackgroundAgents(listener): () => void {
            backgroundAgentListeners.add(listener);
            return (): void => {
                backgroundAgentListeners.delete(listener);
            };
        },
        get workIndex(): WorkIndexSnapshot | undefined {
            return workIndex;
        },
        onWorkIndex(listener): () => void {
            workIndexListeners.add(listener);
            return (): void => {
                workIndexListeners.delete(listener);
            };
        },
        get sessionTitle(): string | undefined {
            return sessionTitle;
        },
        get stopWait(): HostStopWaitResponse | undefined {
            return stopWait;
        },
        get hostLost(): boolean {
            return hostLost;
        },
        onStopWait(listener): () => void {
            stopWaitListeners.add(listener);
            return (): void => {
                stopWaitListeners.delete(listener);
            };
        },
        onSessionTitle(listener): () => void {
            sessionTitleListeners.add(listener);
            return (): void => {
                sessionTitleListeners.delete(listener);
            };
        },
        onSessionShow(listener): () => void {
            sessionShowListeners.add(listener);
            return (): void => {
                sessionShowListeners.delete(listener);
            };
        },
        send(command): Promise<void> {
            if (isClosed || connection.closed || isDetaching) {
                return Promise.reject(new Error("Agent attachment is closed"));
            }
            if (command.type !== "prompt") return connection.send(command);
            const requestId = command.requestId ?? randomUUID();
            if (promptAdmissions.has(requestId)) return Promise.reject(new Error("Prompt request ID is already pending"));
            return new Promise<void>((resolve, reject) => {
                promptAdmissions.set(requestId, { resolve, reject });
                resumeReading?.();
                resumeReading = undefined;
                void connection.send({ ...command, requestId }).catch((error: unknown) => {
                    const pending = promptAdmissions.get(requestId);
                    if (pending === undefined) return;
                    promptAdmissions.delete(requestId);
                    pending.reject(error instanceof Error ? error : new Error(String(error)));
                });
            });
        },
        sendIfCapable(command, capability): Promise<boolean> {
            if (!negotiatedCapabilities.includes(capability)) return Promise.resolve(false);
            return this.send(command).then(() => true);
        },
        receive(signal): Promise<AgentUpdate> {
            return updates.receive(signal).then((update) => {
                if (pendingUpdateCount > 0) {
                    pendingUpdateCount -= 1;
                }
                resumeReading?.();
                resumeReading = undefined;
                if ("seq" in update) {
                    lastDeliveredSequence = update.seq;
                }
                return update;
            });
        },
        requestHistoryPage(before, signal): Promise<HistoryPageResponse> {
            if (!negotiatedCapabilities.includes(
                HOST_CAPABILITY_AGENT_HISTORY_PAGING,
            )) {
                return Promise.reject(
                    new Error("Host connection does not support history paging"),
                );
            }
            if (isClosed || connection.closed || isDetaching) {
                return Promise.reject(new Error("Agent attachment is closed"));
            }
            if (before.length === 0) {
                return Promise.reject(new Error("History page cursor is required"));
            }
            if (pendingHistoryPage !== undefined) {
                return Promise.reject(new HistoryPageRequestError("busy"));
            }
            if (signal?.aborted === true) {
                return Promise.reject(
                    new Error("History page request was aborted"),
                );
            }
            const requestId = `history-page-${nextHistoryPageRequestId}`;
            nextHistoryPageRequestId += 1;
            return new Promise<HistoryPageResponse>((resolve, reject) => {
                const pending: PendingHistoryPage = {
                    requestId,
                    before,
                    resolve,
                    reject,
                    ...(signal === undefined ? {} : { signal }),
                    onAbort: () => undefined,
                };
                pending.onAbort = (): void => {
                    if (pendingHistoryPage !== pending) return;
                    settleHistoryPage();
                    reject(new Error("History page request was aborted"));
                };
                pendingHistoryPage = pending;
                signal?.addEventListener("abort", pending.onAbort, {
                    once: true,
                });
                void connection.send({
                    type: "history_page",
                    request_id: requestId,
                    before,
                }).catch((error: unknown) => {
                    if (pendingHistoryPage !== pending) return;
                    settleHistoryPage();
                    reject(asError(error));
                });
            });
        },
        readImageAttachment(attachmentId, signal): Promise<ImageAttachmentBytes> {
            if (!negotiatedCapabilities.includes(HOST_CAPABILITY_AGENT_IMAGE_READ)) {
                return Promise.reject(new Error("Host connection does not support image reads"));
            }
            if (isClosed || connection.closed || isDetaching) {
                return Promise.reject(new Error("Agent attachment is closed"));
            }
            resumeReading?.();
            resumeReading = undefined;
            return imageReads.start((requestId) => connection.send({
                type: "read_image_attachment",
                request_id: requestId,
                attachment_id: attachmentId,
            }), signal);
        },
        readBackgroundCommandCount(signal): Promise<number> {
            if (!negotiatedCapabilities.includes(
                HOST_CAPABILITY_AGENT_BACKGROUND_COMMAND_COUNT,
            )) {
                return Promise.reject(new Error(
                    "Host connection does not support background command counts",
                ));
            }
            if (isClosed || connection.closed || isDetaching) {
                return Promise.reject(new Error("Agent attachment is closed"));
            }
            if (backgroundCommandCounts.size >= MAX_PENDING_BACKGROUND_COMMAND_COUNTS) {
                return Promise.reject(
                    new Error("Too many pending background command count requests"),
                );
            }
            if (signal?.aborted === true) {
                return Promise.reject(
                    new Error("Background command count request was aborted"),
                );
            }
            const requestId = `background-command-count-${nextBackgroundCommandCountRequestId}`;
            nextBackgroundCommandCountRequestId += 1;
            return new Promise<number>((resolve, reject) => {
                const pending: PendingBackgroundCommandCount = {
                    resolve,
                    reject,
                    ...(signal === undefined ? {} : { signal }),
                    onAbort: () => undefined,
                };
                pending.onAbort = (): void => {
                    if (backgroundCommandCounts.get(requestId) !== pending) return;
                    settleBackgroundCommandCount(requestId);
                    reject(new Error("Background command count request was aborted"));
                };
                backgroundCommandCounts.set(requestId, pending);
                signal?.addEventListener("abort", pending.onAbort, { once: true });
                resumeReading?.();
                resumeReading = undefined;
                void connection.send({
                    type: "read_background_command_count",
                    request_id: requestId,
                }).catch((error: unknown) => {
                    if (backgroundCommandCounts.get(requestId) !== pending) return;
                    settleBackgroundCommandCount(requestId);
                    reject(asError(error));
                });
            });
        },
        listExtensionCommands(): Promise<
            readonly ExtensionCommandDescriptor[]
        > {
            return requestExtension("list", (requestId) => ({
                type: "list_extension_commands",
                request_id: requestId,
            })) as Promise<readonly ExtensionCommandDescriptor[]>;
        },
        runExtensionCommand(
            command: string,
            argumentsText: string,
        ): Promise<ExtensionCommandResult> {
            if (!isExtensionCommandName(command)) {
                return Promise.reject(
                    new Error("Extension command name is invalid"),
                );
            }
            return requestExtension("run", (requestId) => ({
                type: "run_extension_command",
                request_id: requestId,
                command,
                arguments_text: argumentsText,
            })) as Promise<ExtensionCommandResult>;
        },
        release(policy): Promise<AttachmentReleaseResult> {
            if (releasePromise !== undefined) return releasePromise;
            if (!negotiatedCapabilities.includes(
                HOST_CAPABILITY_AGENT_ATTACHMENT_RELEASE,
            )) {
                return Promise.reject(
                    new Error("Host does not support attachment release"),
                );
            }
            if (isClosed || connection.closed || isDetaching) {
                return Promise.reject(new Error("Agent attachment is closed"));
            }
            isDetaching = true;
            failHistoryPage(new DOMException("Agent attachment is released", "AbortError"));
            failBackgroundCommandCounts(new DOMException("Agent attachment is released", "AbortError"));
            imageReads.failAll(new DOMException("Agent attachment is released", "AbortError"));
            resumeReading?.();
            resumeReading = undefined;
            releasePromise = connection.send({
                type: "release_attachment",
                policy,
            }).then(() => released);
            return releasePromise;
        },
        detach(): Promise<void> {
            if (detachPromise !== undefined) {
                return detachPromise;
            }
            if (isClosed || connection.closed) {
                return Promise.reject(new Error("Agent attachment is closed"));
            }
            isDetaching = true;
            failHistoryPage(new DOMException("Agent attachment is detached", "AbortError"));
            failBackgroundCommandCounts(new DOMException("Agent attachment is detached", "AbortError"));
            imageReads.failAll(new DOMException("Agent attachment is detached", "AbortError"));
            resumeReading?.();
            resumeReading = undefined;
            detachPromise = connection.send({ type: "detach" }).then(
                () => detached,
            );
            return detachPromise;
        },
        close(): void {
            fail(new Error("Agent attachment is closed"));
        },
        get closed(): boolean {
            return isClosed || connection.closed;
        },
    };

    async function readMessages(): Promise<void> {
        try {
            while (!isClosed) {
                if (
                    !isDetaching
                    && extensionRequests.size === 0
                    && promptAdmissions.size === 0
                    && backgroundCommandCounts.size === 0
                    && imageReads.size === 0
                    && pendingUpdateCount >= maxPendingUpdates
                ) {
                    await new Promise<void>((resolve) => resumeReading = resolve);
                    continue;
                }
                const value = await connection.receive();
                if (isDetaching) {
                    const releaseResult = parseAttachmentReleased(value, agentId);
                    if (releaseResult !== undefined) {
                        isClosed = true;
                        pendingUpdateCount = 0;
                        failExtensionRequests(
                            new Error("Agent attachment is released"),
                        );
                        failBackgroundCommandCounts(
                            new Error("Agent attachment is released"),
                        );
                        updates.fail(new Error("Agent attachment is released"), {
                            discardBuffered: true,
                        });
                        connection.close();
                        resolveReleased?.(releaseResult);
                        return;
                    }
                    const releaseError = parseAttachmentReleaseRejected(
                        value,
                        agentId,
                    );
                    if (releaseError !== undefined) {
                        isClosed = true;
                        pendingUpdateCount = 0;
                        failExtensionRequests(releaseError);
                        failHistoryPage(releaseError);
                        failBackgroundCommandCounts(releaseError);
                        imageReads.failAll(releaseError);
                        updates.fail(releaseError, { discardBuffered: true });
                        connection.close();
                        rejectReleased?.(releaseError);
                        return;
                    }
                }
                if (isDetaching && isDetached(value)) {
                    isClosed = true;
                    pendingUpdateCount = 0;
                    failExtensionRequests(
                        new Error("Agent attachment is detached"),
                    );
                    failBackgroundCommandCounts(
                        new Error("Agent attachment is detached"),
                    );
                    updates.fail(new Error("Agent attachment is detached"), {
                        discardBuffered: true,
                    });
                    connection.close();
                    resolveDetached?.();
                    return;
                }
                if (isProtocolError(value)) {
                    throw new Error(
                        "Host rejected an unsupported or invalid client command",
                    );
                }
                if (receiveExtensionResponse(value)) {
                    continue;
                }
                if (receiveStopWait(value)) {
                    continue;
                }
                if (receiveWorkIndex(value)) {
                    continue;
                }
                if (receiveBackgroundAgents(value)) {
                    continue;
                }
                if (receiveSessionTitle(value)) {
                    continue;
                }
                if (receiveClientToolCall(value)) continue;
                if (receiveSessionShow(value)) {
                    continue;
                }
                if (receiveHistoryPage(value)) {
                    continue;
                }
                if (imageReads.receive(value)) {
                    continue;
                }
                if (receiveBackgroundCommandCount(value)) {
                    continue;
                }
                const frame = parseAgentUpdateFrame(value);
                if (frame.kind === "invalid") {
                    throw new Error(
                        `Host sent an invalid agent update: ${describeMessage(value)}`,
                    );
                }
                if (frame.kind === "unknown" || frame.kind === "invalid_notice") {
                    if (frame.seq !== undefined) {
                        acceptSequence(frame.seq, "update");
                        if (pendingUpdateCount === 0) {
                            lastDeliveredSequence = frame.seq;
                        }
                    }
                    reportSkippedUpdate(socketPath, frame.kind, frame.seq, value);
                    continue;
                }
                const update = frame.update;
                if (update.type === "prompt_admission") {
                    acceptSequence(update.seq, "update");
                }
                if ((update.type === "prompt_admission" || update.type === "prompt_rejected")
                    && update.requestId !== undefined) {
                    const pending = promptAdmissions.get(update.requestId);
                    if (pending !== undefined) {
                        promptAdmissions.delete(update.requestId);
                        if (update.type === "prompt_admission" && update.status === "accepted") pending.resolve();
                        else pending.reject(new PromptRejectedError(update.reason ?? "The prompt was rejected."));
                        if (update.type === "prompt_rejected") continue;
                    }
                }
                if (update.type === "prompt_admission") {
                    if (pendingUpdateCount === 0) lastDeliveredSequence = update.seq;
                    continue;
                }
                if (pendingUpdateCount >= maxPendingUpdates) {
                    throw new Error(
                        "Agent updates exceeded the client buffer while an extension request was pending",
                    );
                }
                if (update.type === "agent_failed") {
                    failed = true;
                }
                if ("seq" in update) {
                    acceptSequence(
                        update.seq,
                        update.type === "history"
                            ? "history"
                            : update.type === "assistant_thinking_progress" ? "progress" : "update",
                    );
                }
                pendingUpdateCount += 1;
                updates.push(update);
            }
        } catch (error) {
            fail(error instanceof Error ? error : new Error(String(error)));
        }
    }

    // A progress update stands for the reasoning deltas up to its seq, so it may skip numbers.
    function acceptSequence(seq: number, kind: "history" | "progress" | "update"): void {
        if (lastReadSequence === undefined) {
            if (kind !== "history") {
                throw new Error(
                    "Host sent an agent update before its history checkpoint",
                );
            }
        } else if (kind === "history") {
            if (awaitingFirstSequencedReplay
                ? seq < lastReadSequence
                : seq !== lastReadSequence) {
                throw new Error(
                    "Host sent a non-contiguous agent update sequence",
                );
            }
        } else if (kind === "progress") {
            if (seq <= lastReadSequence) {
                throw new Error(
                    "Host sent a non-contiguous agent update sequence",
                );
            }
        } else if (seq !== lastReadSequence + 1) {
            throw new Error(
                "Host sent a non-contiguous agent update sequence",
            );
        }
        lastReadSequence = seq;
        awaitingFirstSequencedReplay = false;
    }

    function fail(error: Error): void {
        if (isClosed) {
            return;
        }
        isClosed = true;
        pendingUpdateCount = 0;
        resumeReading?.();
        resumeReading = undefined;
        updates.fail(error);
        failPromptAdmissions(error);
        failExtensionRequests(error);
        failHistoryPage(error);
        failBackgroundCommandCounts(error);
        imageReads.failAll(error);
        rejectDetached?.(error);
        rejectReleased?.(error);
        connection.close();
    }

    function settleBackgroundCommandCount(requestId: string): PendingBackgroundCommandCount | undefined {
        const pending = backgroundCommandCounts.get(requestId);
        if (pending === undefined) return undefined;
        backgroundCommandCounts.delete(requestId);
        pending.signal?.removeEventListener("abort", pending.onAbort);
        return pending;
    }

    function failBackgroundCommandCounts(error: Error): void {
        for (const requestId of [...backgroundCommandCounts.keys()]) {
            settleBackgroundCommandCount(requestId)?.reject(error);
        }
    }

    // A late reply to an aborted request is dropped; a reply that does not parse closes the attachment.
    function receiveBackgroundCommandCount(value: unknown): boolean {
        if (asRecord(value)?.type !== "background_command_count") return false;
        const response = parseBackgroundCommandCountResponse(value);
        if (response === undefined) {
            throw new Error("Host sent an invalid background command count");
        }
        const pending = settleBackgroundCommandCount(response.request_id);
        if (pending === undefined) return true;
        if (response.count === undefined) {
            pending.reject(new Error("Host has no background command count for this agent"));
        } else {
            pending.resolve(response.count);
        }
        return true;
    }

    function settleHistoryPage(): void {
        const pending = pendingHistoryPage;
        if (pending === undefined) return;
        pendingHistoryPage = undefined;
        pending.signal?.removeEventListener("abort", pending.onAbort);
    }

    function failHistoryPage(error: Error): void {
        const pending = pendingHistoryPage;
        if (pending === undefined) return;
        settleHistoryPage();
        pending.reject(error);
    }

    function receiveHistoryPage(value: unknown): boolean {
        const response = asRecord(value);
        if (response === undefined) return false;
        if (
            response.type !== "history_page"
            && response.type !== "history_page_failed"
        ) {
            return false;
        }
        if (
            typeof response.request_id !== "string"
            || response.request_id.length === 0
        ) {
            return true;
        }
        const pending = pendingHistoryPage;
        if (pending === undefined || pending.requestId !== response.request_id) {
            return true;
        }
        if (response.type === "history_page_failed") {
            const reason = parseHistoryPageFailureReason(response.reason);
            if (reason === undefined) {
                throw new Error(
                    "History page response has an unknown failure reason",
                );
            }
            settleHistoryPage();
            pending.reject(new HistoryPageRequestError(reason));
            return true;
        }
        const parsed = parseHistoryPagePayload(response);
        if (parsed === undefined || parsed.before !== pending.before) {
            throw new Error("History page response does not match its request");
        }
        settleHistoryPage();
        pending.resolve({
            type: "history_page",
            request_id: pending.requestId,
            before: parsed.before,
            entries: parsed.entries,
            page: parsed.page,
        });
        return true;
    }

    function parseHistoryPageFailureReason(
        value: unknown,
    ): HistoryPageFailureReason | undefined {
        return value === "cursor_not_found"
            || value === "page_too_large"
            || value === "busy"
            || value === "unavailable"
            ? value
            : undefined;
    }

    function requestExtension(
        kind: "list" | "run",
        request: (requestId: string) => object,
    ): Promise<unknown> {
        if (isClosed || connection.closed || isDetaching) {
            return Promise.reject(new Error("Agent attachment is closed"));
        }
        if (extensionRequests.size >= MAX_PENDING_EXTENSION_REQUESTS) {
            return Promise.reject(
                new Error("Too many pending extension requests"),
            );
        }
        const requestId = `extension-${nextExtensionRequestId}`;
        nextExtensionRequestId += 1;
        return new Promise((resolve, reject) => {
            extensionRequests.set(requestId, { kind, resolve, reject });
            resumeReading?.();
            resumeReading = undefined;
            void connection.send(request(requestId)).catch((error) => {
                const pending = extensionRequests.get(requestId);
                if (pending !== undefined) {
                    extensionRequests.delete(requestId);
                    pending.reject(asError(error));
                }
            });
        });
    }

    function receiveExtensionResponse(value: unknown): boolean {
        const response = asRecord(value);
        if (
            response === undefined
            || !isExtensionResponseType(response.type)
        ) {
            return false;
        }
        if (typeof response.request_id !== "string") {
            throw new Error("Host sent an invalid extension response");
        }
        const pending = extensionRequests.get(response.request_id);
        if (pending === undefined) {
            throw new Error("Host sent an unknown extension response");
        }
        if (response.type === "extension_command_failed") {
            const failure = parseExtensionFailure(response);
            if (failure === undefined) {
                throw new Error("Host sent an invalid extension response");
            }
            extensionRequests.delete(response.request_id);
            pending.reject(new ExtensionCommandError(
                failure.message
                    ?? `Extension command failed: ${failure.reason}`,
                failure.source,
                failure.reason,
            ));
            return true;
        }
        if (pending.kind === "list") {
            const commands = parseExtensionCommandList(response);
            if (commands === undefined) {
                throw new Error("Host sent an invalid extension response");
            }
            extensionRequests.delete(response.request_id);
            pending.resolve(commands);
            return true;
        }
        const result = response.type === "extension_command_result"
            && hasExactKeys(
                response,
                ["type", "request_id", "result"],
            )
            ? parseExtensionCommandResult(response.result)
            : undefined;
        if (result === undefined) {
            throw new Error("Host sent an invalid extension response");
        }
        extensionRequests.delete(response.request_id);
        pending.resolve(result);
        return true;
    }

    function receiveStopWait(value: unknown): boolean {
        const event = parseHostStopWaitEvent(value);
        if (event === undefined) {
            return false;
        }
        if (event.type === "host_stop_wait") {
            stopWait = event;
        } else if (event.type === "host_stop_wait_cleared") {
            stopWait = undefined;
        } else if (event.type === "host_lost") {
            hostLost = true;
        } else if (event.type === "host_restored") {
            hostLost = false;
        }
        for (const listener of [...stopWaitListeners]) {
            try {
                listener(event);
            } catch {
                // A listener that throws must not close the attachment.
            }
        }
        return true;
    }

    function receiveWorkIndex(value: unknown): boolean {
        if (asRecord(value)?.type !== "work_index") {
            return false;
        }
        const snapshot = parseWorkIndex(asRecord(value)?.index);
        if (snapshot === undefined) {
            throw new Error("Host sent an invalid work index");
        }
        workIndex = snapshot;
        for (const listener of [...workIndexListeners]) {
            try {
                listener(snapshot);
            } catch {
                // A listener that throws must not close the attachment.
            }
        }
        return true;
    }

    function receiveBackgroundAgents(value: unknown): boolean {
        if (asRecord(value)?.type !== "background_agents") {
            return false;
        }
        const snapshot = parseBackgroundAgents(value);
        if (snapshot === undefined) {
            throw new Error("Host sent an invalid background agent count");
        }
        backgroundAgents = snapshot;
        for (const listener of [...backgroundAgentListeners]) {
            try {
                listener(snapshot);
            } catch {
                // A listener that throws must not close the attachment.
            }
        }
        return true;
    }

    function receiveSessionTitle(value: unknown): boolean {
        const record = asRecord(value);
        if (record?.type !== "session_title") {
            return false;
        }
        const title = record.title;
        if (
            record.agent_id !== agentId
            || (title !== undefined
                && (typeof title !== "string" || title.length === 0))
        ) {
            throw new Error("Host sent an invalid session title");
        }
        sessionTitle = title;
        for (const listener of [...sessionTitleListeners]) {
            try {
                listener(title);
            } catch {
                // A listener that throws must not close the attachment.
            }
        }
        return true;
    }

    function receiveClientToolCall(value: unknown): boolean {
        const call = asRecord(value);
        if (call?.type !== "client_tool_call") return false;
        const input = asRecord(call.input);
        const requestId = call.request_id;
        if (!negotiatedCapabilities.includes(HOST_CAPABILITY_CLIENT_TOOLS) || typeof requestId !== "string"
            || typeof call.name !== "string" || !input) throw new Error("Invalid client tool request");
        const tool = clientTools.find((candidate) => candidate.definition.name === call.name);
        const unavailable = { output: "The client tool is unavailable.", isError: true };
        const show = (target: string): Promise<boolean> => new Promise((resolve) => {
            if (sessionShowListeners.size === 0 || isClosed) return resolve(false);
            const timer = setTimeout(() => resolve(false), 7500);
            const confirm = (opened: boolean) => { clearTimeout(timer); resolve(opened); };
            for (const listener of sessionShowListeners) {
                try { listener(target, confirm); } catch { confirm(false); }
            }
        });
        void Promise.resolve().then(() => tool?.run(input, { workspace, show }) ?? unavailable)
            .catch(() => unavailable).then((result) => {
                if (!isClosed) return connection.send({ type: "client_tool_reply", request_id: requestId, output: result.output, isError: result.isError });
            }).catch(() => undefined);
        return true;
    }

    function receiveSessionShow(value: unknown): boolean {
        const record = asRecord(value);
        if (record?.type !== "session_show") {
            return false;
        }
        if (
            record.agent_id !== agentId
            || typeof record.target !== "string"
            || record.target.length === 0
        ) {
            throw new Error("Host sent an invalid show request");
        }
        for (const listener of sessionShowListeners) {
            try { listener(record.target); } catch { continue; }
        }
        return true;
    }

    function failExtensionRequests(error: Error): void {
        for (const pending of extensionRequests.values()) {
            pending.reject(error);
        }
        extensionRequests.clear();
    }

    function failPromptAdmissions(error: Error): void {
        for (const pending of promptAdmissions.values()) pending.reject(error);
        promptAdmissions.clear();
    }
}

function describeMessage(value: unknown): string {
    if (typeof value === "object" && value !== null && !Array.isArray(value)) {
        const type = (value as { type?: unknown }).type;
        if (typeof type === "string") {
            return `type=${type}`;
        }
    }
    try {
        return JSON.stringify(value);
    } catch {
        return String(value);
    }
}

function isAttached(
    value: unknown,
    expectedAgentId: string,
): value is {
    readonly type: "attached";
    readonly agent_id: string;
    readonly workspace: string;
    readonly scratch_directory?: unknown;
    readonly failed?: unknown;
    readonly background_agents: unknown;
    readonly capabilities?: unknown;
    readonly session_id?: unknown;
    readonly session_path?: unknown;
} {
    const response = asRecord(value);
    return response?.type === "attached"
        && response.agent_id === expectedAgentId
        && typeof response.workspace === "string"
        && response.workspace.length > 0
        && (response.failed === undefined || response.failed === true)
        && (response.session_id === undefined
            || (typeof response.session_id === "string" && response.session_id.length > 0))
        && (response.session_path === undefined
            || (typeof response.session_path === "string" && isAbsolute(response.session_path)));
}

function parseBackgroundAgents(
    value: unknown,
): BackgroundAgentsSnapshot | undefined {
    const snapshot = asRecord(value);
    if (
        snapshot === undefined
        || !Number.isSafeInteger(snapshot.running)
        || (snapshot.running as number) < 0
        || typeof snapshot.has_parent !== "boolean"
        || !Array.isArray(snapshot.children)
        || snapshot.children.some((name) => typeof name !== "string")
    ) {
        return undefined;
    }
    return {
        running: snapshot.running as number,
        children: snapshot.children as readonly string[],
        has_parent: snapshot.has_parent,
    };
}

function isAttachFailure(
    value: unknown,
    expectedAgentId: string,
): value is {
    readonly type: "attach_failed";
    readonly agent_id: string;
    readonly reason: AttachFailureReason;
    readonly unavailable_reason?: unknown;
    readonly provider?: unknown;
} {
    const response = asRecord(value);
    return response?.type === "attach_failed"
        && response.agent_id === expectedAgentId
        && (response.reason === "not_found"
            || response.reason === "unavailable"
            || response.reason === "history_paging_required");
}

function isDetached(value: unknown): boolean {
    return asRecord(value)?.type === "detached";
}

function parseAttachmentReleased(
    value: unknown,
    expectedAgentId: string,
): AttachmentReleaseResult | undefined {
    const response = asRecord(value);
    if (
        response === undefined
        || !hasOnlyKeys(response, [
            "type",
            "agent_id",
            "outcome",
            "remaining_interactive_clients",
            "session_retained",
        ])
        || response.type !== "attachment_released"
        || response.agent_id !== expectedAgentId
        || (response.outcome !== "detached" && response.outcome !== "stopped")
        || !Number.isSafeInteger(response.remaining_interactive_clients)
        || (response.remaining_interactive_clients as number) < 0
        || (response.session_retained !== undefined
            && typeof response.session_retained !== "boolean")
    ) {
        return undefined;
    }
    return {
        outcome: response.outcome,
        remainingInteractiveClients:
            response.remaining_interactive_clients as number,
        ...(response.session_retained === undefined
            ? {}
            : { sessionRetained: response.session_retained as boolean }),
    };
}

function parseAttachmentReleaseRejected(
    value: unknown,
    expectedAgentId: string,
): AttachmentReleaseError | undefined {
    const response = asRecord(value);
    if (
        response?.type !== "attachment_release_rejected"
        || response.agent_id !== expectedAgentId
        || (response.reason !== "not_found"
            && response.reason !== "not_owned"
            && response.reason !== "failed"
            && response.reason !== "busy")
    ) {
        return undefined;
    }
    return new AttachmentReleaseError(
        response.reason === "busy"
            ? TRASHING_REFUSAL
            : `Host could not release agent attachment: ${response.reason}`,
        response.reason,
    );
}

function isProtocolError(value: unknown): boolean {
    const response = asRecord(value);
    return response?.type === "protocol_error";
}

function isExtensionResponseType(
    value: unknown,
): value is
    | "extension_command_list"
    | "extension_command_result"
    | "extension_command_failed" {
    return value === "extension_command_list"
        || value === "extension_command_result"
        || value === "extension_command_failed";
}

export function parseExtensionCommandList(
    value: Record<string, unknown>,
): readonly ExtensionCommandDescriptor[] | undefined {
    if (
        !hasExactKeys(value, ["type", "request_id", "commands"])
        || value.type !== "extension_command_list"
        || !Array.isArray(value.commands)
    ) {
        return undefined;
    }
    const commands: ExtensionCommandDescriptor[] = [];
    for (const item of value.commands) {
        const command = asRecord(item);
        if (
            command === undefined
            || !hasExactKeys(
                command,
                ["name", "description", "usage", "source"],
            )
            || typeof command.name !== "string"
            || !isExtensionCommandName(command.name)
            || typeof command.description !== "string"
            || command.description.trim().length === 0
            || typeof command.usage !== "string"
            || command.usage.trim().length === 0
            || typeof command.source !== "string"
            || command.source.trim().length === 0
        ) {
            return undefined;
        }
        commands.push({
            name: command.name,
            description: command.description,
            usage: command.usage,
            source: command.source,
        });
    }
    return commands;
}

export function parseExtensionFailure(
    value: Record<string, unknown>,
): {
    readonly source: string;
    readonly reason: ExtensionCommandError["reason"];
    readonly message?: string;
} | undefined {
    if (
        !hasExactKeys(value, ["type", "request_id", "failure"])
        || value.type !== "extension_command_failed"
    ) {
        return undefined;
    }
    const failure = asRecord(value.failure);
    if (
        failure === undefined
        || !hasOnlyKeys(failure, ["source", "reason", "message"])
        || typeof failure.source !== "string"
        || failure.source.trim().length === 0
        || !isExtensionFailureReason(failure.reason)
        || (
            failure.message !== undefined
            && typeof failure.message !== "string"
        )
    ) {
        return undefined;
    }
    return {
        source: failure.source,
        reason: failure.reason,
        ...(
            failure.message === undefined
            || failure.message.trim().length === 0
            ? {}
            : { message: failure.message as string }),
    };
}

function isExtensionFailureReason(
    value: unknown,
): value is ExtensionCommandError["reason"] {
    return value === "unavailable"
        || value === "handler_failed"
        || value === "timeout"
        || value === "cancelled"
        || value === "invalid_result";
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
    return typeof value === "object" && value !== null && !Array.isArray(value)
        ? value as Record<string, unknown>
        : undefined;
}

function hasExactKeys(
    value: Record<string, unknown>,
    keys: readonly string[],
): boolean {
    const actual = Object.keys(value);
    return actual.length === keys.length
        && keys.every((key) => Object.hasOwn(value, key));
}

function hasOnlyKeys(
    value: Record<string, unknown>,
    keys: readonly string[],
): boolean {
    return Object.keys(value).every((key) => keys.includes(key));
}

function asError(value: unknown): Error {
    return value instanceof Error ? value : new Error(String(value));
}

function positiveInteger(value: number, name: string): number {
    if (!Number.isSafeInteger(value) || value <= 0) {
        throw new Error(`${name} must be a positive integer`);
    }
    return value;
}
