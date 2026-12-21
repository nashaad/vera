
import { EngineEventBus, type EngineEvent } from "../../engine/events.ts";
import type { TurnHaltCheck } from "../../engine/run-turn.ts";
import type { InboundCommandRouter, ToolApprovalResult } from "../../engine/inbound-command-router.ts";
import { ToolHooks, type SessionStartContribution } from "../../engine/hooks.ts";
import type {
    HostBoundary,
    HostBoundaryOffers,
} from "../../engine/host-boundary.ts";
import type { LoadAgentsReply, LoopState } from "../../engine/host-protocol.ts";
import type { InstructionRoot } from "../../engine/memory.ts";
import type { ApprovalMode } from "../../engine/permissions.ts";
import type {
    ContextualContributionContext,
    PromptContribution,
} from "../../engine/prompt-contributions.ts";
import type { ReviewLog, ReviewLogEntry } from "../../engine/review-log.ts";
import type { ToolReviewDecision } from "../../engine/reviewer.ts";
import type { ReviewDecisionMediationSpec } from "../../engine/loop-services.ts";
import { ManagedProcessRegistry } from "../../tools/process-runtime.ts";
import type { CommandSandbox, SandboxInspector } from "../../sandbox/types.ts";
import type { SkillFileCheck, ToolRuntime } from "../../tools/runtime.ts";
import type {
    AppliedToolEffectOutput,
    CommitEffect,
    RegisteredTool,
    RegisteredToolDefinition,
    ToolExecutionResult,
} from "../../tools/types.ts";
import type {
    SkillCommandCatalog,
    SkillInvocationDecision,
} from "../../skills/commands.ts";
import type { JsonPipe } from "./pipe.ts";
import { WorkerSessionStore } from "./session.ts";
import type {
    DeliveryDiscardedNotification,
    DeliveryPendingReply,
    DeliveryPendingRequest,
    WorkerHostCapabilities,
    WorkerSessionSeed,
} from "./start.ts";
import {
    bindRemoteCompaction,
    type CompactionWireSpec,
    unboundWireStrategy,
} from "../../engine/compaction-binding.ts";
import type { ToolResultLimits } from "../../engine/tool-result-history.ts";
import {
    CompletionUnavailableError,
    type CompleteText,
    type CompletionRequest,
} from "../../engine/completion-service.ts";
import type { CompactionCompleteReply } from "../../engine/host-protocol.ts";

export interface RemoteHostBoundaryOptions {
    readonly pipe: JsonPipe;
    readonly session: WorkerSessionSeed;
    readonly offers: HostBoundaryOffers;
    readonly capabilities: WorkerHostCapabilities;
    readonly state: LoopState;
    readonly sandbox?: CommandSandbox & SandboxInspector;
    readonly localExtensionTools?: readonly RegisteredTool[];
    readonly extensionToolDefinitions?: readonly RegisteredToolDefinition[];
    readonly compaction?: CompactionWireSpec;
    readonly toolResults?: ToolResultLimits;
    readonly haltCheck?: TurnHaltCheck;
    readonly onInboundReady?: (inbound: InboundCommandRouter) => void;
    readonly onReplicaDiverged: (error: Error) => void;
}

export interface RemoteHostBoundary {
    readonly boundary: HostBoundary;
    acceptNotification(body: unknown): void;
}

export function createRemoteHostBoundary(
    options: RemoteHostBoundaryOptions,
): RemoteHostBoundary {
    const { pipe, capabilities } = options;
    let state = options.state;

    const store = WorkerSessionStore.seed(
        options.session.path,
        options.session.header,
    );
    if (capabilities.hasPendingDeliveryTurn) store.useHostDeliveryState();
    store.watchDivergence(options.onReplicaDiverged);
    store.applyCommittedLines(options.session.lineCount);
    store.setAppender(async (record) => {
        const reply = await pipe.request({
            method: "session.append",
            record,
        }) as { readonly lineNumber: number };
        return reply.lineNumber;
    });

    const eventBus = new EngineEventBus();
    let injecting = false;
    eventBus.subscribe((event: EngineEvent) => {
        if (injecting) {
            return;
        }
        pipe.notify({ method: "event.emit", event });
    });

    const hooks = capabilities.hooks
        ? remoteHooks(pipe)
        : new ToolHooks();
    const processRegistry = new ManagedProcessRegistry({
        onProcessStarted: (pid, startedAt) =>
            pipe.notify({ method: "process.started", pid, started_at: startedAt }),
        onProcessSettled: (pid) =>
            pipe.notify({ method: "process.settled", pid }),
        ...(capabilities.processObservations === true ? {
            onObservationStarted: async (observation) => {
                await pipe.request({ method: "process.observationStart", observation }, AbortSignal.timeout(30_000));
            },
            onObservationSettled: async (settlement) => {
                await pipe.request({ method: "process.observationSettled", settlement }, AbortSignal.timeout(30_000));
            },
            onObservationInterrupted: async (observation) => {
                await pipe.request({ method: "process.observationInterrupted", observation }, AbortSignal.timeout(30_000));
            },
        } : {}),
        onLiveCountChanged: (ownerId, count, oldestStartedAt) =>
            pipe.notify({
                method: "process.count", ownerId, count,
                ...(oldestStartedAt === undefined ? {} : { oldestStartedAt }),
            }),
        ...(options.sandbox === undefined ? {} : { sandbox: options.sandbox }),
    });

    const reviewLog: ReviewLog | undefined = capabilities.reviewLog
        ? (entry: ReviewLogEntry): void => {
            pipe.notify({ method: "reviewLog.append", entry });
        }
        : undefined;

    // A tool the worker loaded wins by name; every other host tool stays reachable over the boundary.
    const localExtensionTools = options.localExtensionTools ?? [];
    const localNames = new Set(
        localExtensionTools.map((tool) => tool.definition.name),
    );
    const extensionTools = [
        ...localExtensionTools,
        ...(options.extensionToolDefinitions ?? [])
            .filter((registered) => !localNames.has(registered.definition.name))
            .map(
        (registered): RegisteredTool => ({
            definition: registered.definition,
            ...(registered.invocation === undefined
                ? {}
                : { invocation: registered.invocation }),
            ...(registered.agents === undefined
                ? {}
                : { agents: registered.agents }),
            ...(registered.enabledByDefault === undefined
                ? {}
                : { enabledByDefault: registered.enabledByDefault }),
            ...(registered.commandInput === undefined
                ? {}
                : { commandInput: registered.commandInput }),
            ...(registered.extensionId === undefined
                ? {}
                : { extensionId: registered.extensionId }),
            ...(registered.permissionOperation === undefined
                ? {}
                : { permissionOperation: registered.permissionOperation }),
            ...(registered.permissionInputs === undefined
                ? {}
                : { permissionInputs: registered.permissionInputs }),
            async execute(
                input: Readonly<Record<string, unknown>>,
                context: ToolRuntime,
                signal: AbortSignal,
            ): Promise<ToolExecutionResult> {
                const callId = newCallId();
                const abort = (): void =>
                    pipe.notify({ method: "call.cancel", callId });
                signal.addEventListener("abort", abort, { once: true });
                try {
                    const reply = await pipe.request({
                        method: "tool.execute",
                        callId,
                        name: registered.definition.name,
                        input,
                        userInvokedSkill: context.userInvokedSkill,
                        allowedSkills: context.allowedSkills,
                    }) as { readonly result: ToolExecutionResult };
                    return reply.result;
                } finally {
                    signal.removeEventListener("abort", abort);
                }
            },
        }),
            ),
    ];

    let compaction: ReturnType<typeof bindRemoteCompaction>;
    if (options.compaction !== undefined) {
        compaction = bindRemoteCompaction(
            options.compaction,
            (rung, slot) => completeOverPipe(pipe, rung, slot),
        );
        if (compaction === undefined) {
            const strategyId = unboundWireStrategy(options.compaction)
                ?? options.compaction.strategyId;
            throw new Error(
                `Worker cannot reconstruct compaction strategy `
                    + `${strategyId}.`,
            );
        }
    }

    const boundary: HostBoundary = {
        offers: options.offers,
        readState: () => state,
        ...(options.sandbox === undefined ? {} : {
            readSandboxInspection: () => options.sandbox!.inspection(),
        }),
        ...(capabilities.loadAgents === true ? {
            loadAgents: async () => {
                const reply = await pipe.request({
                    method: "agents.load",
                }) as LoadAgentsReply;
                return reply.agents;
            },
        } : {}),
        ...(capabilities.updateApprovalMode
            ? {
                updateApprovalMode: async (
                    mode: ApprovalMode,
                ): Promise<ApprovalMode | undefined> => {
                    const reply = await pipe.request({
                        method: "approval.update",
                        mode,
                    }) as { readonly mode?: ApprovalMode };
                    return reply.mode;
                },
            }
            : {}),
        ...(capabilities.reviewToolCall
            ? {
                reviewToolCall: async (
                    request,
                    signal,
                ): Promise<ToolReviewDecision> => {
                    const callId = newCallId();
                    const abort = (): void =>
                        pipe.notify({ method: "call.cancel", callId });
                    signal?.addEventListener("abort", abort, { once: true });
                    try {
                        const reply = await pipe.request({
                            method: "review.toolCall",
                            callId,
                            request,
                        }) as { readonly decision: ToolReviewDecision };
                        return reply.decision;
                    } finally {
                        signal?.removeEventListener("abort", abort);
                    }
                },
            }
            : {}),
        ...(capabilities.mediateReviewDecision
            ? {
                mediateReviewDecision: async (request) => {
                    const reply = await pipe.request({
                        method: "review.mediate",
                        request,
                    }) as { readonly mediation?: ReviewDecisionMediationSpec };
                    return reply.mediation;
                },
            }
            : {}),
        ...(capabilities.requestMediatedApproval
            ? {
                requestMediatedApproval: async (call, reason, options) => {
                    const { signal, ...wireOptions } = options;
                    if (signal?.aborted === true) return { behavior: "deny" as const, reason: "" };
                    const callId = newCallId();
                    const abort = (): void => pipe.notify({ method: "call.cancel", callId });
                    signal?.addEventListener("abort", abort, { once: true });
                    try {
                        const reply = await pipe.request({
                            method: "approval.request",
                            callId,
                            call,
                            reason,
                            options: wireOptions,
                        }) as { readonly result: ToolApprovalResult };
                        return reply.result;
                    } finally {
                        signal?.removeEventListener("abort", abort);
                    }
                },
            }
            : {}),
        ...(capabilities.relayToolApproval
            ? {
                relayToolApproval: async (update, sourceAgentId, sourceTask, signal) => {
                    if (signal.aborted) return "deny" as const;
                    const callId = newCallId();
                    const abort = (): void => pipe.notify({ method: "call.cancel", callId });
                    signal.addEventListener("abort", abort, { once: true });
                    try {
                        const reply = await pipe.request({
                            method: "approval.relay",
                            callId,
                            update,
                            sourceAgentId,
                            sourceTask,
                        }) as { readonly decision: "allow_once" | "deny" };
                        return reply.decision;
                    } finally {
                        signal.removeEventListener("abort", abort);
                    }
                },
            }
            : {}),
        ...(capabilities.applyHostToolEffect
            ? {
                applyHostToolEffect: async (
                    effect,
                    signal,
                    context,
                ): Promise<AppliedToolEffectOutput> => {
                    const callId = newCallId();
                    const abort = (): void =>
                        pipe.notify({ method: "call.cancel", callId });
                    signal.addEventListener("abort", abort, { once: true });
                    try {
                        const reply = await pipe.request({
                            method: "effect.apply",
                            callId,
                            effect,
                            context,
                        }) as {
                            readonly output: AppliedToolEffectOutput;
                        };
                        return reply.output;
                    } finally {
                        signal.removeEventListener("abort", abort);
                    }
                },
            }
            : {}),
        ...(capabilities.requestMissingSubagentConfiguration
            ? {
                requestMissingSubagentConfiguration: async (
                    request,
                    context,
                    signal,
                ) => {
                    const callId = newCallId();
                    const abort = (): void =>
                        pipe.notify({ method: "call.cancel", callId });
                    signal.addEventListener("abort", abort, { once: true });
                    try {
                        const reply = await pipe.request({
                            method: "subagent.configure",
                            callId,
                            request,
                            context,
                        }) as { readonly resolution: never };
                        return reply.resolution;
                    } finally {
                        signal.removeEventListener("abort", abort);
                    }
                },
            }
            : {}),
        ...(capabilities.applyCommittedToolEffect
            ? {
                applyCommittedToolEffect: async (
                    effect: CommitEffect,
                ): Promise<void> => {
                    await pipe.request({ method: "effect.commit", effect });
                },
            }
            : {}),
        ...(capabilities.loadContextualContributions
            ? {
                loadContextualContributions: async (
                    instructionRoot: InstructionRoot,
                    allowedSkills?: readonly string[],
                    context?: ContextualContributionContext,
                ): Promise<readonly PromptContribution[]> => {
                    const reply = await pipe.request({
                        method: "contributions.load",
                        instructionRoot,
                        ...(allowedSkills === undefined
                            ? {}
                            : { allowedSkills }),
                        ...(context === undefined ? {} : { context }),
                    }) as {
                        readonly contributions: readonly PromptContribution[];
                    };
                    return reply.contributions;
                },
            }
            : {}),
        ...(capabilities.checkSkillFile
            ? {
                checkSkillFile: async (
                    check: SkillFileCheck,
                ): Promise<string | undefined> => {
                    const reply = await pipe.request({
                        method: "skills.checkFile",
                        check,
                    }) as { readonly refusal?: string };
                    return reply.refusal;
                },
            }
            : {}),
        owned: {
            clientTools: {
                list: async (owner) => await pipe.request({ method: "clientTools.list", owner }) as readonly RegisteredToolDefinition[],
                async run(owner, name, input, signal) {
                    signal.throwIfAborted();
                    const callId = newCallId();
                    const cancel = () => pipe.notify({ method: "call.cancel", callId });
                    signal.addEventListener("abort", cancel, { once: true });
                    try {
                        return await pipe.request({ method: "clientTools.run", owner, name, input, callId }) as import("../../tools/types.ts").ToolOutput;
                    } finally {
                        signal.removeEventListener("abort", cancel);
                    }
                },
            },
            sessionStore: store,
            eventBus,
            hooks,
            processRegistry,
            ...(reviewLog === undefined ? {} : { reviewLog }),
            ...(extensionTools.length === 0 ? {} : { extensionTools }),
            ...(compaction === undefined ? {} : { compaction }),
            ...(options.toolResults === undefined
                ? {}
                : { toolResults: options.toolResults }),
            ...(options.haltCheck === undefined
                ? {}
                : { haltCheck: options.haltCheck }),
            router: {
                ...(options.onInboundReady === undefined
                    ? {}
                    : { onInboundReady: options.onInboundReady }),
                ...(capabilities.selectAgent
                    ? {
                        selectAgent: async (name: string) => {
                            const reply = await pipe.request({
                                method: "agent.select",
                                name,
                            }) as {
                                readonly selected?: {
                                    readonly name: string;
                                    readonly tools?: readonly string[];
                                    readonly skills?: readonly string[];
                                    readonly posture?: string;
                                    readonly notice?: string;
                                };
                            };
                            return reply.selected;
                        },
                    }
                    : {}),
                ...(capabilities.listSkills
                    ? {
                        listSkills: async (): Promise<SkillCommandCatalog> => {
                            const reply = await pipe.request({
                                method: "skills.list",
                            }) as { readonly catalog: SkillCommandCatalog };
                            return reply.catalog;
                        },
                    }
                    : {}),
                ...(capabilities.invokeSkill
                    ? {
                        invokeSkill: async (
                            name: string,
                        ): Promise<SkillInvocationDecision> => {
                            const reply = await pipe.request({
                                method: "skills.invoke",
                                name,
                            }) as {
                                readonly decision: SkillInvocationDecision;
                            };
                            return reply.decision;
                        },
                    }
                    : {}),
                ...(capabilities.hasPendingDeliveryTurn
                    ? {
                        hasPendingDeliveryTurn: async (): Promise<boolean> => {
                            try {
                                const reply = await pipe.request({
                                    method: "delivery.pending",
                                } satisfies DeliveryPendingRequest) as DeliveryPendingReply;
                                return reply.pending;
                            } catch {
                                // A host built before this request drops the turn, as it always did.
                                return false;
                            }
                        },
                    }
                    : {}),
                onDeliveryTurnDiscarded: (reason): void => {
                    pipe.notify({
                        method: "delivery.discarded",
                        reason,
                    } satisfies DeliveryDiscardedNotification);
                },
                sendTimelineReply: (ownerId, update): void => {
                    pipe.notify({
                        method: "client.update",
                        ownerId,
                        update,
                    });
                },
                sendSessionNameReply: (ownerId, update): void => {
                    pipe.notify({
                        method: "client.update",
                        ownerId,
                        update,
                    });
                },
                sendOneshotReply: (ownerId, update): void => {
                    pipe.notify({
                        method: "client.update",
                        ownerId,
                        update,
                    });
                },
            },
        },
    };

    return {
        boundary,
        acceptNotification(body: unknown): void {
            const message = body as { readonly method?: string };
            if (message.method === "session.record") {
                const record = body as {
                    readonly lineNumber: number;
                    readonly record: Record<string, unknown>;
                };
                try {
                    store.applyHostRecord(record.lineNumber, record.record);
                } catch {
                    // The store reported it through onReplicaDiverged.
                }
                return;
            }
            if (message.method === "state.changed") {
                state = (body as { readonly state: LoopState }).state;
                return;
            }
            if (message.method === "event.inject") {
                injecting = true;
                try {
                    eventBus.emit((body as { readonly event: EngineEvent })
                        .event);
                } finally {
                    injecting = false;
                }
                return;
            }
        },
    };
}

async function requestHook(
    pipe: JsonPipe,
    method: string,
    payload: unknown,
    options: { readonly timeoutMs: number; readonly signal?: AbortSignal },
): Promise<unknown> {
    const signal = options.signal;
    signal?.throwIfAborted();
    const callId = newCallId();
    let started = false;
    const cancel = (): void => {
        if (started) pipe.notify({ method: "call.cancel", callId });
    };
    signal?.addEventListener("abort", cancel, { once: true });
    try {
        signal?.throwIfAborted();
        const pending = pipe.request({ method, callId, payload, options: { timeoutMs: options.timeoutMs } }, signal);
        started = true;
        if (signal?.aborted) cancel();
        return await pending;
    } finally {
        signal?.removeEventListener("abort", cancel);
    }
}

function remoteHooks(pipe: JsonPipe): ToolHooks {
    const hooks = new ToolHooks();
    hooks.runPreToolUse = async (payload, options) => {
        const reply = await requestHook(pipe, "hook.preToolUse", payload, options) as { readonly outcome: never };
        return reply.outcome;
    };
    hooks.runPostToolUse = async (payload, options) => {
        const reply = await requestHook(pipe, "hook.postToolUse", payload, options) as { readonly result: never };
        return reply.result;
    };
    hooks.runSessionStart = async (payload, options) => {
        const reply = await pipe.request({
            method: "hook.sessionStart",
            payload,
            options,
        }) as { readonly contributions: readonly SessionStartContribution[] };
        return reply.contributions;
    };
    hooks.runPreTurn = async (payload, options) => {
        const reply = await requestHook(pipe, "hook.preTurn", payload, options) as { readonly outcome: never };
        return reply.outcome;
    };
    hooks.runTurnEnding = async (payload, options) => {
        const reply = await requestHook(pipe, "hook.turnEnding", payload, options) as { readonly outcome: never };
        return reply.outcome;
    };
    hooks.notifySubagentFinished = (payload) => {
        pipe.notify({ method: "hook.subagentFinished", payload });
    };
    return hooks;
}

let callCounter = 0;

function newCallId(): string {
    callCounter += 1;
    return `w${callCounter}`;
}

function completeOverPipe(
    pipe: JsonPipe,
    rung: number,
    role: string,
): CompleteText {
    return async (request, signal) => {
        if (signal.aborted) {
            throw new CompletionUnavailableError("Cancelled.");
        }
        const callId = newCallId();
        const abort = (): void =>
            pipe.notify({ method: "call.cancel", callId });
        signal.addEventListener("abort", abort, { once: true });
        try {
            if (signal.aborted) {
                abort();
                throw new CompletionUnavailableError("Cancelled.");
            }
            const reply = await pipe.request({
                method: "compaction.complete",
                callId,
                role,
                rung,
                prompt: completionPrompt(request),
                ...(request.systemPrompt.length === 0
                    ? {}
                    : { system: request.systemPrompt }),
            }) as CompactionCompleteReply;
            if (signal.aborted) {
                throw new CompletionUnavailableError("Cancelled.");
            }
            if (reply.unavailable !== undefined) {
                throw new CompletionUnavailableError(
                    reply.unavailable.reason,
                    reply.unavailable.roomRelated,
                    reply.unavailable.preserveHistory === true,
                );
            }
            if (reply.text === undefined || reply.model === undefined) {
                throw new CompletionUnavailableError(
                    "The host returned no summary.",
                );
            }
            return {
                text: reply.text,
                model: reply.model,
                ...(reply.provider === undefined
                    ? {}
                    : { provider: reply.provider }),
            };
        } finally {
            signal.removeEventListener("abort", abort);
        }
    };
}

function completionPrompt(request: CompletionRequest): string {
    const parts: string[] = [];
    for (const message of request.messages) {
        if (message.role !== "user" && message.role !== "assistant") {
            continue;
        }
        for (const block of message.content) {
            if (block.type === "text" && block.text.length > 0) {
                parts.push(block.text);
            }
        }
    }
    return parts.join("\n\n");
}
