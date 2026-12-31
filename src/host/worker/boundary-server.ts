
import type { EngineEvent } from "../../engine/events.ts";
import type { LoopState } from "../../engine/host-protocol.ts";
import type { RunHeadlessLoopServices } from "../../engine/loop-services.ts";
import type { ContextualContributionContext } from "../../engine/prompt-contributions.ts";
import type { AgentUpdate } from "../../engine/protocol.ts";
import type { EngineCommand } from "../../engine/timeline-control.ts";
import type { ReviewLogEntry } from "../../engine/review-log.ts";
import type { SessionStore } from "../../store/session-store.ts";
import type { SubagentFinishedHookPayload } from "../../sdk/hooks.ts";
import type { RegisteredTool } from "../../tools/types.ts";
import type { ManagedProcessObservationHandlers, ManagedProcessObservationStart, ManagedProcessObservationSettlement } from "../../tools/process-runtime.ts";
import { ToolRuntime, type SkillFileCheck } from "../../tools/runtime.ts";
import { skillScriptTool } from "../../skills/script.ts";
import type { JsonPipe } from "./pipe.ts";
import type { DeliveryDiscardedNotification, DeliveryPendingReply } from "./start.ts";
import { CompletionUnavailableError } from "../../engine/completion-service.ts";

export interface WorkerBoundaryServerOptions {
    readonly pipe: JsonPipe;
    readonly store: SessionStore;
    readonly services: RunHeadlessLoopServices;
    readonly extensionTools?: readonly RegisteredTool[];
    readonly toolRuntime?: ToolRuntime;
    readonly onClientUpdate?: (update: AgentUpdate, ownerId?: string) => void;
    readonly onWorkerFinished?: (error?: string) => void;
    readonly onProcessStarted?: (pid: number, startedAt: string) => void;
    readonly onProcessSettled?: (pid: number) => void;
    readonly processObservations?: ManagedProcessObservationHandlers;
    readonly onProcessCountChanged?: (ownerId: string, count: number, oldestStartedAt?: number) => void;
    readonly onBlockAck?: (ack: SessionBlockAck) => void;
}

export type SessionBlockAck =
    | { readonly method: "session.latched"; readonly requestId: string; readonly latched: boolean }
    | { readonly method: "session.released"; readonly requestId: string }
    | { readonly method: "session.cutAck"; readonly requestId: string; readonly ok: boolean }
    | { readonly method: "session.turnMessageAck"; readonly requestId: string; readonly accepted: boolean };

export interface WorkerBoundaryServer {
    handleRequest(body: unknown): Promise<unknown>;
    handleNotification(body: unknown): void;
    pushRecord(lineNumber: number, record: Record<string, unknown>): void;
    pushState(state: LoopState): void;
    injectEvent(event: EngineEvent): void;
    sendCommand(command: EngineCommand): void;
    readonly lastLineNumber: number;
}

export function createWorkerBoundaryServer(
    options: WorkerBoundaryServerOptions,
): WorkerBoundaryServer {
    const { pipe, services } = options;
    const cancellers = new Map<string, AbortController>();
    let pipeClosed = false;
    void pipe.closed.then(() => {
        pipeClosed = true;
        for (const controller of cancellers.values()) controller.abort();
    });
    async function runHookCall<T>(
        callId: string | undefined,
        run: (signal: AbortSignal) => Promise<T>,
    ): Promise<T> {
        const controller = new AbortController();
        if (callId !== undefined) {
            if (typeof callId !== "string" || callId.length === 0) throw new Error("Invalid worker call ID");
            if (cancellers.has(callId)) throw new Error("Duplicate worker call ID");
            cancellers.set(callId, controller);
        }
        if (pipeClosed) controller.abort();
        let onAbort: (() => void) | undefined;
        const cancelled = new Promise<never>((_resolve, reject) => {
            onAbort = () => reject(controller.signal.reason);
            if (controller.signal.aborted) onAbort();
            else controller.signal.addEventListener("abort", onAbort, { once: true });
        });
        try {
            const work = Promise.resolve().then(() => {
                controller.signal.throwIfAborted();
                return run(controller.signal);
            });
            return await Promise.race([work, cancelled]);
        } finally {
            if (onAbort !== undefined) controller.signal.removeEventListener("abort", onAbort);
            if (callId !== undefined && cancellers.get(callId) === controller) cancellers.delete(callId);
        }
    }
    const toolsByName = new Map(
        (options.extensionTools ?? []).map((tool) => [tool.definition.name, tool]),
    );
    let lineNumber = options.store.appendedLineCount?.() ?? 0;
    // One bus, two processes. An event arriving from the worker is emitted here for the host's own subscribers, and must not be sent straight back to the worker that produced it.
    let ingesting = false;
    services.eventBus?.subscribe((event: EngineEvent) => {
        if (ingesting) {
            return;
        }
        pipe.notify({ method: "event.inject", event });
    });
    const reportHookFailure = (event: EngineEvent): void => {
        if (services.eventBus === undefined) pipe.notify({ method: "event.inject", event });
        else services.eventBus.emit(event);
    };

    const server: WorkerBoundaryServer = {
        async handleRequest(body: unknown): Promise<unknown> {
            const message = body as { readonly method: string };
            switch (message.method) {
                case "process.observationStart": {
                    const { observation } = body as { readonly observation: ManagedProcessObservationStart };
                    if (options.processObservations?.onObservationStarted === undefined
                        || observation?.ownerId !== options.store.header.id) {
                        throw new Error("Process observation owner is not this worker's session");
                    }
                    await options.processObservations.onObservationStarted(observation);
                    return null;
                }
                case "process.observationInterrupted": {
                    const { observation } = body as { readonly observation: ManagedProcessObservationStart };
                    if (options.processObservations?.onObservationInterrupted === undefined
                        || observation?.ownerId !== options.store.header.id) {
                        throw new Error("Process observation owner is not this worker's session");
                    }
                    await options.processObservations.onObservationInterrupted(observation);
                    return null;
                }
                case "process.observationSettled": {
                    const { settlement } = body as { readonly settlement: ManagedProcessObservationSettlement };
                    if (options.processObservations?.onObservationSettled === undefined
                        || settlement?.ownerId !== options.store.header.id) {
                        throw new Error("Process observation owner is not this worker's session");
                    }
                    await options.processObservations.onObservationSettled(settlement);
                    return null;
                }
                case "session.append": {
                    const request = body as {
                        readonly record: Record<string, unknown>;
                    };
                    const line = await options.store.appendForeignRecord(
                        request.record,
                    );
                    lineNumber = line;
                    return { lineNumber: line };
                }
                case "agent.select": {
                    const request = body as { readonly name: string };
                    const selected = await services.router?.selectAgent?.(
                        request.name,
                    );
                    return selected === undefined ? {} : { selected };
                }
                case "agents.load": {
                    if (services.loadAgents === undefined) {
                        throw new Error("The host offers no agent catalog");
                    }
                    return { agents: await services.loadAgents() };
                }
                case "skills.list": {
                    if (services.router?.listSkills === undefined) {
                        throw new Error("The host offers no skill catalog");
                    }
                    return {
                        catalog: await services.router.listSkills(),
                    };
                }
                case "skills.checkFile": {
                    if (services.checkSkillFile === undefined) {
                        throw new Error("The host offers no skill file check");
                    }
                    const request = body as { readonly check: SkillFileCheck };
                    const refusal = await services.checkSkillFile(request.check);
                    return refusal === undefined ? {} : { refusal };
                }
                case "skills.invoke": {
                    if (services.router?.invokeSkill === undefined) {
                        throw new Error("The host offers no skill invocation");
                    }
                    const request = body as { readonly name: string };
                    return {
                        decision: await services.router.invokeSkill(
                            request.name,
                        ),
                    };
                }
                case "delivery.pending": {
                    const pending = await services.router?.hasPendingDeliveryTurn?.();
                    const reply: DeliveryPendingReply = {
                        pending: pending === true
                            || options.store.pendingDeliveries().length > 0
                            || options.store.hasUnansweredDeliveryTurn(),
                    };
                    return reply;
                }
                case "approval.update": {
                    const request = body as { readonly mode: never };
                    const mode = await services.updateApprovalMode?.(
                        request.mode,
                    );
                    return mode === undefined ? {} : { mode };
                }
                case "review.toolCall": {
                    const request = body as {
                        readonly callId: string;
                        readonly request: never;
                    };
                    const controller = new AbortController();
                    cancellers.set(request.callId, controller);
                    try {
                        const decision = await services.reviewToolCall?.(
                            request.request,
                            controller.signal,
                        );
                        return { decision };
                    } finally {
                        cancellers.delete(request.callId);
                    }
                }
                case "review.mediate": {
                    const request = body as { readonly request: never };
                    const mediation = await services.mediateReviewDecision?.(request.request);
                    return mediation === undefined ? {} : { mediation };
                }
                case "approval.request": {
                    const request = body as {
                        readonly callId: string;
                        readonly call: import("../../sdk/hooks.ts").HookToolCall;
                        readonly reason: string;
                        readonly options: Omit<import("../../engine/inbound-command-router.ts").ToolApprovalOptions, "signal">;
                    };
                    if (services.requestMediatedApproval === undefined) {
                        throw new Error("The host offers no mediated approval");
                    }
                    const controller = new AbortController();
                    cancellers.set(request.callId, controller);
                    try {
                        return {
                            result: await services.requestMediatedApproval(
                                request.call,
                                request.reason,
                                { ...request.options, signal: controller.signal },
                            ),
                        };
                    } finally {
                        cancellers.delete(request.callId);
                    }
                }
                case "approval.relay": {
                    const request = body as {
                        readonly callId: string;
                        readonly update: import("../../engine/protocol.ts").ToolApprovalUiRequestUpdate;
                        readonly sourceAgentId: string;
                        readonly sourceTask: string;
                    };
                    if (services.relayToolApproval === undefined) {
                        throw new Error("The host offers no child approval relay");
                    }
                    const controller = new AbortController();
                    cancellers.set(request.callId, controller);
                    try {
                        return {
                            decision: await services.relayToolApproval(
                                request.update,
                                request.sourceAgentId,
                                request.sourceTask,
                                controller.signal,
                            ),
                        };
                    } finally {
                        cancellers.delete(request.callId);
                    }
                }
                case "effect.apply": {
                    const request = body as {
                        readonly callId: string;
                        readonly effect: never;
                        readonly context: never;
                    };
                    if (services.applyToolEffect === undefined) {
                        throw new Error(
                            "The host applies no tool effects",
                        );
                    }
                    const controller = new AbortController();
                    cancellers.set(request.callId, controller);
                    try {
                        return {
                            output: await services.applyToolEffect(
                                request.effect,
                                controller.signal,
                                request.context,
                            ),
                        };
                    } finally {
                        cancellers.delete(request.callId);
                    }
                }
                case "subagent.configure": {
                    const request = body as {
                        readonly callId: string;
                        readonly request: never;
                        readonly context: never;
                    };
                    if (
                        services.requestMissingSubagentConfiguration
                            === undefined
                    ) {
                        throw new Error(
                            "The host offers no subagent configuration workflow",
                        );
                    }
                    const controller = new AbortController();
                    cancellers.set(request.callId, controller);
                    try {
                        return {
                            resolution: await services
                                .requestMissingSubagentConfiguration(
                                    request.request,
                                    request.context,
                                    controller.signal,
                                ),
                        };
                    } finally {
                        cancellers.delete(request.callId);
                    }
                }
                case "effect.commit": {
                    const request = body as { readonly effect: never };
                    await services.applyCommittedToolEffect?.(request.effect);
                    return { result: null };
                }
                case "contributions.load": {
                    const request = body as {
                        readonly instructionRoot: never;
                        readonly allowedSkills?: readonly string[];
                        readonly context?: ContextualContributionContext;
                    };
                    const contributions = await services
                        .loadContextualContributions?.(
                            request.instructionRoot,
                            request.allowedSkills,
                            request.context,
                        ) ?? [];
                    return { contributions };
                }
                case "clientTools.list": {
                    const { owner } = body as { owner: string };
                    return await services.clientTools?.list(owner) ?? [];
                }
                case "clientTools.run": {
                    const request = body as { owner: string; name: string; input: Record<string, unknown>; callId: string };
                    const controller = new AbortController();
                    cancellers.set(request.callId, controller);
                    try {
                        return await services.clientTools?.run(request.owner, request.name, request.input, controller.signal)
                            ?? { kind: "output", output: "Client tools are unavailable.", isError: true };
                    } finally {
                        cancellers.delete(request.callId);
                    }
                }
                case "tool.execute": {
                    const request = body as {
                        readonly callId: string;
                        readonly name: string;
                        readonly input: Readonly<Record<string, unknown>>;
                        readonly userInvokedSkill?: string;
                        readonly allowedSkills?: readonly string[];
                    };
                    const tool = toolsByName.get(request.name);
                    if (tool === undefined || options.toolRuntime === undefined) {
                        throw new Error(
                            `No extension tool named ${request.name}`,
                        );
                    }
                    const controller = new AbortController();
                    cancellers.set(request.callId, controller);
                    try {
                        let runtime = options.toolRuntime;
                        if (request.name === skillScriptTool.definition.name) {
                            runtime = new ToolRuntime(
                                runtime.workspace,
                                undefined,
                                runtime.stashDirectory,
                                runtime.env,
                                runtime.instructionRoot,
                                runtime.processes,
                                runtime.isSubagent,
                                runtime.scratchDirectory,
                            );
                            runtime.sessionId = options.toolRuntime.sessionId;
                            runtime.readRoots = options.toolRuntime.readRoots;
                            runtime.readAddedFolders =
                                options.toolRuntime.readAddedFolders;
                            // A skill script runs sandboxed like any other
                            // command, so it needs the same identity the
                            // executor set on the request's runtime.
                            runtime.currentToolCallId =
                                options.toolRuntime.currentToolCallId;
                            runtime.readApprovalMode =
                                options.toolRuntime.readApprovalMode;
                            runtime.userInvokedSkill = request.userInvokedSkill;
                            runtime.allowedSkills = request.allowedSkills;
                        }
                        const result = await tool.execute(
                            request.input,
                            runtime,
                            controller.signal,
                        );
                        return { result };
                    } finally {
                        cancellers.delete(request.callId);
                    }
                }
                case "hook.preToolUse": {
                    const request = body as {
                        readonly callId?: string;
                        readonly payload: import("../../sdk/hooks.ts").PreToolUseHookPayload;
                        readonly options?: { readonly timeoutMs?: number };
                    };
                    const outcome = await runHookCall(request.callId, async (signal) => await services.hooks?.runPreToolUse(
                        request.payload,
                        {
                            timeoutMs: request.options?.timeoutMs ?? 60_000,
                            signal,
                            onFailure: (error) => reportHookFailure({
                                type: "tool_hook_failed",
                                phase: "pre_tool_use",
                                toolCall: request.payload.toolCall,
                                error,
                            }),
                        },
                    ) ?? { power: "observe" });
                    return { outcome };
                }
                case "hook.postToolUse": {
                    const request = body as {
                        readonly callId?: string;
                        readonly payload: never;
                        readonly options?: { readonly timeoutMs?: number };
                    };
                    const result = await runHookCall(request.callId, async (signal) => await services.hooks?.runPostToolUse(
                        request.payload,
                        { timeoutMs: request.options?.timeoutMs ?? 5_000, signal },
                    ));
                    return { result };
                }
                case "hook.sessionStart": {
                    const request = body as {
                        readonly payload: never;
                        readonly options: never;
                    };
                    const contributions = await services.hooks?.runSessionStart(
                        request.payload,
                        request.options,
                    ) ?? [];
                    return { contributions };
                }
                case "hook.preTurn": {
                    const request = body as {
                        readonly callId?: string;
                        readonly payload: import("../../sdk/hooks.ts").PreTurnHookPayload;
                        readonly options?: { readonly timeoutMs?: number };
                    };
                    const outcome = await runHookCall(request.callId, async (signal) => await services.hooks?.runPreTurn(
                        request.payload,
                        {
                            timeoutMs: request.options?.timeoutMs ?? 60_000,
                            signal,
                            onFailure: (error) => reportHookFailure({
                                type: "turn_hook_failed",
                                phase: "pre_turn",
                                error,
                            }),
                        },
                    ) ?? {
                        payload: request.payload,
                        result: { power: "observe" },
                        contexts: [],
                    });
                    return { outcome };
                }
                case "hook.turnEnding": {
                    const request = body as {
                        readonly callId?: string;
                        readonly payload: never;
                        readonly options?: { readonly timeoutMs?: number };
                    };
                    const outcome = await runHookCall(request.callId, async (signal) => await services.hooks?.runTurnEnding(
                        request.payload,
                        { timeoutMs: request.options?.timeoutMs ?? 60_000, signal },
                    ) ?? {});
                    return { outcome };
                }
                case "compaction.complete": {
                    const request = body as {
                        readonly callId: string;
                        readonly role: string;
                        readonly prompt: string;
                        readonly system?: string;
                        readonly rung?: number;
                    };
                    const rungIndex = request.rung ?? 0;
                    const rung = services.compaction?.rungs[rungIndex];
                    if (rung === undefined) {
                        return {
                            unavailable: {
                                reason: `Compaction rung ${rungIndex} is not bound for this session.`,
                                roomRelated: false,
                            },
                        };
                    }
                    const complete = Object.hasOwn(rung.models, request.role)
                        ? rung.models[request.role]
                        : undefined;
                    if (complete === undefined) {
                        return {
                            unavailable: {
                                reason: `No model is bound to the ${request.role} slot.`,
                                roomRelated: false,
                            },
                        };
                    }
                    const controller = new AbortController();
                    cancellers.set(request.callId, controller);
                    try {
                        const result = await complete({
                            systemPrompt: request.system ?? "",
                            messages: [{
                                role: "user",
                                content: [{
                                    type: "text",
                                    text: request.prompt,
                                }],
                            }],
                        }, controller.signal);
                        return {
                            text: result.text,
                            model: result.model,
                            ...(result.provider === undefined
                                ? {}
                                : { provider: result.provider }),
                        };
                    } catch (error) {
                        if (error instanceof CompletionUnavailableError) {
                            return {
                                unavailable: {
                                    reason: error.message,
                                    roomRelated: error.roomRelated,
                                    ...(error.preserveHistory
                                        ? { preserveHistory: true }
                                        : {}),
                                },
                            };
                        }
                        throw error;
                    } finally {
                        cancellers.delete(request.callId);
                    }
                }
                default:
                    throw new Error(
                        `The host does not answer ${message.method}`,
                    );
            }
        },
        handleNotification(body: unknown): void {
            const message = body as { readonly method: string };
            if (message.method === "call.cancel") {
                const { callId } = body as { readonly callId: string };
                cancellers.get(callId)?.abort();
                return;
            }
            if (message.method === "event.emit") {
                const { event } = body as { readonly event: EngineEvent };
                ingesting = true;
                try {
                    services.eventBus?.emit(event);
                } finally {
                    ingesting = false;
                }
                return;
            }
            if (message.method === "hook.subagentFinished") {
                const { payload } = body as {
                    readonly payload: SubagentFinishedHookPayload;
                };
                services.hooks?.notifySubagentFinished(payload);
                return;
            }
            if (message.method === "delivery.discarded") {
                const { reason } = body as DeliveryDiscardedNotification;
                services.router?.onDeliveryTurnDiscarded?.(reason);
                return;
            }
            if (message.method === "reviewLog.append") {
                const { entry } = body as { readonly entry: ReviewLogEntry };
                services.reviewLog?.(entry);
                return;
            }
            if (message.method === "client.update") {
                const { update, ownerId } = body as {
                    readonly update: AgentUpdate;
                    readonly ownerId?: string;
                };
                options.onClientUpdate?.(update, ownerId);
                return;
            }
            if (message.method === "worker.finished") {
                const { error } = body as { readonly error?: string };
                options.onWorkerFinished?.(error);
                return;
            }
            if (message.method === "process.started") {
                const { pid, started_at } = body as { readonly pid: number; readonly started_at: string };
                options.onProcessStarted?.(pid, started_at);
                return;
            }
            if (
                message.method === "session.latched"
                || message.method === "session.released"
                || message.method === "session.cutAck"
                || message.method === "session.turnMessageAck"
            ) {
                options.onBlockAck?.(body as SessionBlockAck);
                return;
            }
            if (message.method === "process.settled") {
                const { pid } = body as { readonly pid: number };
                options.onProcessSettled?.(pid);
                return;
            }
            if (message.method === "process.count") {
                const { ownerId, count, oldestStartedAt } = body as {
                    readonly ownerId?: unknown; readonly count?: unknown; readonly oldestStartedAt?: unknown;
                };
                if (typeof ownerId !== "string" || ownerId.trim().length === 0
                    || typeof count !== "number" || !Number.isSafeInteger(count) || count < 0) return;
                if (oldestStartedAt !== undefined
                    && (typeof oldestStartedAt !== "number" || !Number.isSafeInteger(oldestStartedAt) || oldestStartedAt < 0)) return;
                options.onProcessCountChanged?.(ownerId, count, oldestStartedAt);
                return;
            }
        },
        pushRecord(line: number, record: Record<string, unknown>): void {
            lineNumber = line;
            pipe.notify({
                method: "session.record",
                lineNumber: line,
                record,
            });
        },
        pushState(state: LoopState): void {
            pipe.notify({ method: "state.changed", state });
        },
        injectEvent(event: EngineEvent): void {
            pipe.notify({ method: "event.inject", event });
        },
        sendCommand(command: EngineCommand): void {
            pipe.notify({ method: "client.command", command });
        },
        get lastLineNumber(): number {
            return lineNumber;
        },
    };
    return server;
}
