import { randomUUID } from "node:crypto";
import type { VeraExtensionConfig } from "../../config.ts";
import { DEFAULT_AGENT } from "../../agents/definition.ts";
import { AsyncQueue } from "../../engine/async-queue.ts";
import { InboundCommandRouter } from "../../engine/inbound-command-router.ts";
import { createModelFailureRecorder } from "../../engine/model-failure-recorder.ts";
import type { RunHeadlessLoopData, RunHeadlessLoopServices } from "../../engine/loop-services.ts";
import { isOneshotReplyUpdate, isSessionNameReplyUpdate, isTimelineReplyUpdate, isToolApprovalUiRequestUpdate, type AgentUpdate, type ToolApprovalUiRequestUpdate } from "../../engine/protocol.ts";
import { subagentAssignmentPolicy } from "../../engine/subagent-assignment.ts";
import { resolveSpawnModelChoice, subagentModelBoundary, type MissingSubagentConfigurationRequest, type SpawnModelResolution, type SubagentPoolPolicy } from "../../engine/subagent.ts";
import type { EngineCommand } from "../../engine/timeline-control.ts";
import { SessionStore } from "../../store/session-store.ts";
import { ToolRuntime } from "../../tools/runtime.ts";
import { asyncSubagentStartedText } from "../../tools/subagent-started.ts";
import type { ApplyToolEffect, CloseSubagentEffect, MessageSubagentEffect, NotifyParentEffect, RegisteredTool, SpawnAsyncSubagentEffect, ToolEffectContext, ToolOutput } from "../../tools/types.ts";
import { HOST_OWNED_COMMANDS, ReportedWorkerFailure, WorkerCapReachedError, cancelledSubagentConfiguration, defaultConcurrentWorkerCap, loopStateOf, requestedSubagentLabel, subagentResolutionLabel, unavailableSubagentConfiguration, workerExtensionsEnabled, workerOutcomeDetail } from "./helpers.ts";
import { pushedStateKey } from "./pushed-state.ts";
import { resolveBackgroundSpawnAgent } from "./spawn-agent.ts";
import { CHILD_TOOL_APPROVAL_TIMEOUT_MS, closeSubagentOutput, type PendingSubagentConfigurationBatch, type PendingSubagentLaunch, type RegisteredAgentEntry, type SessionBlockControl } from "./support.ts";
import { recordDeliveryAndNotify } from "../delivery-notifier.ts";
import { ResidentAgent, SessionBlockedError, type AgentAttachment } from "../resident-agent.ts";
import { startSeededWorker, type WorkerHandle } from "../worker/handle.ts";
import type { WorkerAdapterSpec } from "../worker/start.ts";
import type { AgentRegistry } from "../agent-registry.ts";
import { denialApprovalLimitForRequest } from "../review-decision-mediation.ts";
import { isDirectAsyncChild } from "./child-ownership.ts";
import type { ChildApprovalRelayOutcome } from "./subagent-services.ts";

export type { ChildApprovalRelayOutcome } from "./subagent-services.ts";

const CLOSE_ABORT_TIMEOUT_MS = 2_000;

export interface SubagentParent {
    readonly id: string;
    readonly store?: SessionStore;
}

export function workerAdapterSpecFor(reg: AgentRegistry, store: SessionStore, entry: RegisteredAgentEntry): WorkerAdapterSpec | undefined {
        // A worker builds its own adapter, which would bypass the meter.
        if (reg.options.workerAdapterSpec === undefined || entry.limits !== undefined) {
            return undefined;
        }
        return reg.options.workerAdapterSpec({
            provider: entry.modelSettings.provider ?? reg.defaultProvider,
            repoRoot: store.header.cwd,
            sessionId: store.header.id,
        });
    }

export function workerExtensions(reg: AgentRegistry): readonly VeraExtensionConfig[] | undefined {
        if (!workerExtensionsEnabled()) {
            return undefined;
        }
        const configured = reg.options.workerExtensions?.() ?? [];
        return configured.length === 0 ? undefined : configured;
    }

export function pushWorkerState(reg: AgentRegistry, id: string): void {
        const entry = reg.agents.get(id);
        const worker = entry?.worker;
        if (worker === undefined || entry?.loopServices === undefined) return;
        const state = loopStateOf(entry.loopServices);
        entry.pushedStateKey = pushedStateKey(reg, entry);
        worker.pushState(state);
    }

export { pushChangedWorkerState } from "./pushed-state.ts";

export function pushWorkerStateEverywhere(reg: AgentRegistry): void {
        for (const id of reg.agents.keys()) reg.pushWorkerState(id);
    }

export function liveWorkerCount(reg: AgentRegistry): number {
        let count = 0;
        for (const entry of reg.agents.values()) {
            if (entry.worker !== undefined) count += 1;
        }
        return count;
    }

function hostToolRuntime(
    store: SessionStore,
    data: RunHeadlessLoopData,
    services: RunHeadlessLoopServices,
): ToolRuntime {
    const runtime = new ToolRuntime(
        store.header.cwd,
        undefined,
        undefined,
        data.toolEnv,
        data.instructionRoot?.path,
        undefined,
        store.header.parentId !== undefined,
    );
    runtime.readToolOptions = services.readToolOptions;
    runtime.sessionId = store.header.id;
    runtime.readRoots = store.header.readRoots;
    runtime.readAddedFolders = () => store.addedFolders();
    return runtime;
}

export function forwardWorkerUpdate(agent: ResidentAgent, update: AgentUpdate, ownerId: string | undefined): void {
        if (ownerId === undefined) {
            // The worker's last updates can land after the conversation closed or failed; broadcast would throw on them.
            if (agent.closed || agent.failed) return;
            agent.engine.send(update);
            return;
        }
        if (isTimelineReplyUpdate(update)) {
            agent.sendTimelineReply(ownerId, update);
            return;
        }
        if (isSessionNameReplyUpdate(update)) {
            agent.sendSessionNameReply(ownerId, update);
            return;
        }
        if (isOneshotReplyUpdate(update)) {
            agent.sendOneshotReply(ownerId, update);
            return;
        }
        throw new Error(
            `Worker sent an unowned private update: ${update.type}`,
        );
    }

export async function runInWorker(reg: AgentRegistry, options: {
        readonly agent: ResidentAgent;
        readonly store: SessionStore;
        readonly entry: RegisteredAgentEntry;
        readonly adapter: WorkerAdapterSpec;
        readonly data: RunHeadlessLoopData;
        readonly services: RunHeadlessLoopServices;
        readonly extensionTools?: readonly RegisteredTool[];
    }): Promise<void> {
        const { agent, store, services } = options;
        const cap = reg.options.maxConcurrentWorkers
            ?? defaultConcurrentWorkerCap();
        if (reg.liveWorkerCount() >= cap) {
            throw new WorkerCapReachedError(cap);
        }
        const workerExtensions = reg.workerExtensions();
        // A question needs the owner router here and the worker's loop listening there, in either order.
        let heardWorker = false;
        let ownerRouterSet = false;
        let closedTurnFinished = false;
        let resolveClosedTurn: (() => void) | undefined;
        const markReady = (): void => {
            if (heardWorker && ownerRouterSet) options.entry.markLoopReady();
        };
        const handle = await startSeededWorker({
            store,
            model: reg.defaultModel,
            ...(reg.defaultReasoningEffort === undefined
                ? {}
                : { reasoningEffort: reg.defaultReasoningEffort }),
            adapter: options.adapter,
            data: options.data,
            services,
            ...(reg.options.processObservations === undefined ? {} : { processObservations: reg.options.processObservations }),
            ...(reg.options.sessionBlockDirectory === undefined
                ? {}
                : { blockedDirectory: reg.options.sessionBlockDirectory }),
            offers: {
                approvalModeRead: services.readApprovalMode !== undefined,
                modelSettings: services.readModelSettings !== undefined,
                selectedAgent: services.readSelectedAgent !== undefined,
            },
            state: loopStateOf(services),
            ...(workerExtensions === undefined
                ? {}
                : { extensions: workerExtensions }),
            ...(reg.options.home === undefined
                ? {}
                : { home: reg.options.home }),
            ...(options.extensionTools === undefined
                ? {}
                : {
                    extensionTools: options.extensionTools,
                    toolRuntime: hostToolRuntime(store, options.data, services),
                }),
            onProcessCountChanged: (ownerId, count, oldestStartedAt) => {
                if (ownerId !== store.header.id) return;
                options.entry.backgroundCommandsChangedAt = Date.now();
                if (count === 0) delete options.entry.backgroundCommands;
                else options.entry.backgroundCommands = count;
                if (count === 0 || oldestStartedAt === undefined) delete options.entry.backgroundCommandsOldestStartedAt;
                else options.entry.backgroundCommandsOldestStartedAt = oldestStartedAt;
                reg.notifyRosterChanged();
            },
            onUpdate: (update, ownerId) => {
                if (agent.closed && ownerId === undefined && update.type === "turn_finished") {
                    closedTurnFinished = true;
                    resolveClosedTurn?.();
                }
                forwardWorkerUpdate(agent, update, ownerId);
                // A root update comes from the worker's loop, which listens for events by the time it sends one.
                if (ownerId === undefined) {
                    heardWorker = true;
                    markReady();
                }
            },
        });
        options.entry.worker = handle;
        let workerExited = false;
        void handle.outcome.then(() => {
            workerExited = true;
            resolveClosedTurn?.();
        });
        options.entry.blockControl = workerBlockControl(agent, handle);
        // A worker started on a blocked session halts itself; the host counts that halt from the start.
        if (reg.blockRefusalFor(store.header.id) !== undefined) {
            agent.noteRouterHalted(false);
        }
        // The ledger stays in the host; the worker's events reach it on this bus.
        const stopRecordingFailures = services.modelFailureLedger === undefined
                || services.eventBus === undefined
            ? undefined
            : services.eventBus.subscribe(createModelFailureRecorder({
                ledger: services.modelFailureLedger,
                sessionId: store.header.id,
            }));
        const pumping = new AbortController();
        let stopping = false;
        const ownerCommands = new AsyncQueue<EngineCommand>();
        options.entry.workerOwnerRouter = new InboundCommandRouter(
            {
                send: (update) => agent.engine.send(update),
                receive: (signal) => ownerCommands.receive(signal),
            },
            options.entry.events,
            {
                ...(services.readModelSettings === undefined
                    ? {}
                    : {
                        readModelSettings: () => {
                            reg.pushWorkerState(agent.id);
                            return services.readModelSettings!();
                        },
                    }),
                ...(services.readApprovalMode === undefined
                    ? {}
                    : { readApprovalMode: services.readApprovalMode }),
                ...(services.router ?? {}),
                sendSessionFolderReply: services.router?.sendSessionFolderReply
                    ?? ((_ownerId, reply) => agent.engine.send(reply)),
                sendSessionNameReply: services.router?.sendSessionNameReply
                    ?? ((_ownerId, reply) => agent.engine.send(reply)),
                hasPendingDeliveryTurn: () => false,
            },
        );
        ownerRouterSet = true;
        markReady();
        void (async () => {
            for (;;) {
                const command = await agent.engine.receive(pumping.signal);
                if (
                    HOST_OWNED_COMMANDS.has(command.type)
                    || (
                        command.type === "ui_response"
                        && options.entry.workerOwnerRouter?.ownsUiRequest(
                            command.requestId,
                        ) === true
                    )
                ) {
                    ownerCommands.push(command);
                    continue;
                }
                handle.send(command);
            }
        })().catch(async () => {
            if (agent.closed && !pumping.signal.aborted) {
                stopping = true;
                if (agent.hasPendingTurn() && !closedTurnFinished) {
                    await new Promise<void>((resolve) => {
                        const timer = setTimeout(resolve, CLOSE_ABORT_TIMEOUT_MS);
                        resolveClosedTurn = () => {
                            clearTimeout(timer);
                            resolve();
                        };
                    });
                }
                if (!workerExited) handle.kill();
            }
        });
        try {
            const outcome = await handle.outcome;
            if (stopping || agent.closed) {
                try {
                    await store.exclusively(async () => {});
                    if (options.entry.releasingForTransfer !== true) {
                        await store.finishAbortedTurn();
                        for (const queued of store.queuedPrompts()) {
                            await store.removeQueuedPrompt(queued.id);
                        }
                    }
                } catch (error) {
                    options.entry.closeFailure = error;
                    options.entry.failure = error;
                }
                return;
            }
            if (outcome.kind === "finished" || outcome.kind === "failed") {
                await store.exclusively(async () => {});
                for (const queued of store.queuedPrompts()) {
                    await store.removeQueuedPrompt(queued.id);
                }
            }
            if (outcome.kind === "finished") {
                return;
            }
            const detail = workerOutcomeDetail(outcome);
            throw outcome.kind === "failed" && handle.reportedFailure
                ? new ReportedWorkerFailure(detail)
                : new Error(detail);
        } finally {
            stopRecordingFailures?.();
            pumping.abort();
            ownerCommands.fail(new Error("The worker owner channel closed"));
            options.entry.workerOwnerRouter = undefined;
            if (options.entry.worker === handle) {
                options.entry.worker = undefined;
                options.entry.blockControl = undefined;
            }
        }
    }

// Block answers from the worker move the host counters with the worker's router.
export function workerBlockControl(agent: ResidentAgent, handle: WorkerHandle): SessionBlockControl {
    return {
        confirmBlock: async (timeoutMs) => {
            const latched = await handle.confirmBlock(timeoutMs);
            if (latched) agent.noteRouterHalted(false);
            return latched;
        },
        releaseBlock: async (timeoutMs) => {
            const released = await handle.releaseBlock(timeoutMs);
            if (released) agent.noteRouterCleared();
            return released;
        },
    };
}

export function requestMissingSubagentConfiguration(reg: AgentRegistry, entry: RegisteredAgentEntry, request: MissingSubagentConfigurationRequest, context: ToolEffectContext, signal: AbortSignal): Promise<SpawnModelResolution> {
        if (entry.store.header.delegation !== undefined) {
            return Promise.resolve({
                ok: false,
                reason: "unavailable",
                error: "A delegated session cannot widen its persisted subagent model boundary.",
            });
        }
        if (signal.aborted) {
            return Promise.resolve(cancelledSubagentConfiguration());
        }

        let queue = reg.pendingSubagentConfigurations.get(entry.agent.id);
        if (queue === undefined) {
            queue = [];
            reg.pendingSubagentConfigurations.set(entry.agent.id, queue);
        }
        let batch = queue.at(-1);
        if (batch === undefined || batch.processing) {
            batch = {
                id: randomUUID(),
                entryId: entry.agent.id,
                actions: [],
                abort: new AbortController(),
                scheduled: false,
                processing: false,
            };
            queue.push(batch);
        }
        const target = batch;
        const result = new Promise<SpawnModelResolution>((resolve) => {
            const action: PendingSubagentLaunch = {
                id: randomUUID(),
                request: structuredClone(request),
                context: structuredClone(context),
                signal,
                resolve,
                settled: false,
            };
            action.onAbort = () => {
                reg.settlePendingSubagentLaunch(
                    action,
                    cancelledSubagentConfiguration(),
                );
                if (target.actions.every((candidate) => candidate.settled)) {
                    target.abort.abort();
                    if (!target.processing) {
                        reg.completeSubagentConfigurationBatch(target);
                    }
                }
            };
            target.actions.push(action);
            signal.addEventListener("abort", action.onAbort, { once: true });
        });
        reg.scheduleSubagentConfigurationBatch(target);
        return result;
    }

export function scheduleSubagentConfigurationBatch(reg: AgentRegistry, batch: PendingSubagentConfigurationBatch): void {
        const queue = reg.pendingSubagentConfigurations.get(batch.entryId);
        if (
            queue?.[0] !== batch
            || batch.scheduled
            || batch.processing
        ) return;
        batch.scheduled = true;
        setTimeout(() => {
            batch.scheduled = false;
            batch.processing = true;
            void reg.processMissingSubagentConfiguration(batch).catch(
                () => reg.finishSubagentConfigurationBatch(
                    batch,
                    unavailableSubagentConfiguration(),
                ),
            );
        }, 0);
    }

export async function processMissingSubagentConfiguration(reg: AgentRegistry, batch: PendingSubagentConfigurationBatch): Promise<void> {
        const entry = reg.agents.get(batch.entryId);
        const router = entry === undefined
            ? undefined
            : entry.workerOwnerRouter ?? entry.inbound;
        const active = (): PendingSubagentLaunch[] =>
            batch.actions.filter((action) => !action.settled);
        if (
            entry === undefined
            || entry.agent.closed
            || !entry.agent.attached
            || router === undefined
            || active().length === 0
        ) {
            reg.finishSubagentConfigurationBatch(
                batch,
                unavailableSubagentConfiguration(),
            );
            return;
        }

        let choices = active().map((action) =>
            reg.resolveConfiguredSubagentLaunch(entry, action));
        const needsConfiguration = choices.some((choice) =>
            !choice.resolution.ok
            && choice.resolution.reason === "configuration_required");
        if (needsConfiguration) {
            let outcome: "configured" | "cancelled" | "unavailable";
            try {
                outcome = await router.requestConfigurationRequired({
                    destination: {
                        kind: "model_assignment",
                        assignment: "subagents",
                    },
                    reason: active().length === 1
                        ? "A subagent launch is waiting, but no subagent models are configured."
                        : `${active().length} subagent launches are waiting, but no subagent models are configured.`,
                    pendingAction: {
                        id: batch.id,
                        kind: "subagent_launch",
                        count: active().length,
                    },
                }, { signal: batch.abort.signal });
            } catch {
                outcome = "unavailable";
            }
            if (outcome !== "configured") {
                reg.finishSubagentConfigurationBatch(
                    batch,
                    outcome === "cancelled"
                        ? cancelledSubagentConfiguration()
                        : unavailableSubagentConfiguration(),
                );
                return;
            }

            reg.pushWorkerState(entry.agent.id);
            choices = active().map((action) =>
                reg.resolveConfiguredSubagentLaunch(entry, action));
        }
        const failed = choices.find((choice) => !choice.resolution.ok);
        if (failed !== undefined) {
            for (const choice of choices) {
                reg.settlePendingSubagentLaunch(
                    choice.action,
                    choice.resolution.ok ? failed.resolution : choice.resolution,
                );
            }
            reg.completeSubagentConfigurationBatch(batch);
            return;
        }

        const replacements = choices.map((choice) => {
            const resolution = choice.resolution;
            if (!resolution.ok) return "";
            const requested = requestedSubagentLabel(choice.action.request);
            const replacement = subagentResolutionLabel(resolution);
            return `${requested}→${replacement}`;
        });
        const confirmationRouter = entry.workerOwnerRouter ?? entry.inbound;
        if (confirmationRouter === undefined || entry.agent.closed) {
            reg.finishSubagentChoices(
                choices,
                unavailableSubagentConfiguration(),
            );
            reg.completeSubagentConfigurationBatch(batch);
            return;
        }
        const confirmation = await confirmationRouter.requestUserQuestion({
            question: `Continue ${choices.length} waiting subagent launch${
                choices.length === 1 ? "" : "es"
            }?\n${replacements.join(" · ")}`,
            choices: [
                {
                    id: "continue",
                    label: "Continue",
                    description: "Start these waiting launches once with the configured replacements.",
                },
                {
                    id: "cancel",
                    label: "Cancel",
                    description: "Start none of the waiting launches.",
                },
            ],
        }, { signal: batch.abort.signal });
        if (
            confirmation.outcome !== "selected"
            || confirmation.choice.id !== "continue"
        ) {
            reg.finishSubagentChoices(
                choices,
                cancelledSubagentConfiguration(),
            );
            reg.completeSubagentConfigurationBatch(batch);
            return;
        }
        for (const choice of choices) {
            reg.settlePendingSubagentLaunch(choice.action, choice.resolution);
        }
        reg.completeSubagentConfigurationBatch(batch);
    }

export function resolveConfiguredSubagentLaunch(reg: AgentRegistry, entry: RegisteredAgentEntry, action: PendingSubagentLaunch): {
        readonly action: PendingSubagentLaunch;
        readonly resolution: SpawnModelResolution;
    } {
        const policy = reg.options.readPolicy === undefined
            ? { allowSelf: true }
            : reg.options.readPolicy(entry.store.header.cwd);
        const pool = reg.options.readPool === undefined
            ? undefined
            : () => reg.options.readPool?.(entry.store.header.cwd) ?? [];
        let resolution = resolveSpawnModelChoice(
            action.request,
            action.context,
            pool,
            reg.options.subagentModel,
            policy,
            action.request.agentDefault,
        );
        if (
            !resolution.ok
            && resolution.reason === "not_permitted"
            && action.request.model !== undefined
        ) {
            resolution = resolveSpawnModelChoice(
                {},
                action.context,
                pool,
                reg.options.subagentModel,
                policy,
                action.request.agentDefault,
            );
        }
        return { action, resolution };
    }

export function finishSubagentConfigurationBatch(reg: AgentRegistry, batch: PendingSubagentConfigurationBatch, resolution: SpawnModelResolution): void {
        for (const action of batch.actions) {
            reg.settlePendingSubagentLaunch(action, resolution);
        }
        reg.completeSubagentConfigurationBatch(batch);
    }

export function completeSubagentConfigurationBatch(reg: AgentRegistry, batch: PendingSubagentConfigurationBatch): void {
        const queue = reg.pendingSubagentConfigurations.get(batch.entryId);
        if (queue === undefined) return;
        const index = queue.indexOf(batch);
        if (index === -1) return;
        queue.splice(index, 1);
        if (queue.length === 0) {
            reg.pendingSubagentConfigurations.delete(batch.entryId);
            return;
        }
        reg.scheduleSubagentConfigurationBatch(queue[0]!);
    }

export function finishSubagentChoices(reg: AgentRegistry, choices: readonly {
            readonly action: PendingSubagentLaunch;
            readonly resolution: SpawnModelResolution;
        }[], resolution: SpawnModelResolution): void {
        for (const choice of choices) {
            reg.settlePendingSubagentLaunch(choice.action, resolution);
        }
    }

export function settlePendingSubagentLaunch(_reg: AgentRegistry, action: PendingSubagentLaunch, resolution: SpawnModelResolution): void {
        if (action.settled) return;
        action.settled = true;
        if (action.onAbort !== undefined) {
            action.signal.removeEventListener("abort", action.onAbort);
        }
        action.resolve(resolution);
    }

export async function spawnAsyncSubagent(reg: AgentRegistry, parentStore: SessionStore, effect: SpawnAsyncSubagentEffect, context: Parameters<ApplyToolEffect>[2], signal: AbortSignal): Promise<ToolOutput> {
        const admission = reg.subagentAdmission;
        const running = admission === undefined ? [...reg.agents.values()].filter(
            (entry) =>
                entry.kind === "background"
                && entry.parentId === parentStore.header.id
                && entry.failure === undefined
                && !entry.agent.failed
                && !entry.agent.closed
                && entry.pendingAsyncTurns > 0,
        ).length
            + (reg.startingBackgroundAgents.get(parentStore.header.id) ?? 0) : 0;
        const admitted = admission === undefined
            ? running < reg.maxConcurrentBackgroundAgents
            : await admission.reserveSubagentStart(parentStore.header.id, reg.maxConcurrentBackgroundAgents);
        if (!admitted) {
            return {
                kind: "output",
                output: `Async subagent limit reached `
                    + `(${reg.maxConcurrentBackgroundAgents} running).`,
                isError: true,
            };
        }
        if (admission === undefined) {
            reg.startingBackgroundAgents.set(
                parentStore.header.id,
                (reg.startingBackgroundAgents.get(parentStore.header.id) ?? 0) + 1,
            );
        }
        let policy: SubagentPoolPolicy;
        let resolved: SpawnModelResolution;
        let child: ResidentAgent;
        try {
            const named = effect.agent === undefined
                ? undefined
                : await resolveBackgroundSpawnAgent(reg, parentStore.header.cwd, effect.agent, context);
            if (named?.ok === false) {
                return { kind: "output", output: named.error, isError: true };
            }
            const assignment = named?.snapshot.subagentAssignment;
            const agentDefault = effect.model === undefined ? named?.defaultModel : undefined;
            policy = reg.options.readPolicy === undefined
                ? { allowSelf: true }
                : reg.options.readPolicy(parentStore.header.cwd);
            policy = subagentAssignmentPolicy(policy, assignment) ?? policy;
            resolved = resolveSpawnModelChoice(
                effect,
                context,
                reg.options.readPool === undefined
                    ? undefined
                    : () => reg.options.readPool?.(parentStore.header.cwd) ?? [],
                reg.options.subagentModel,
                policy,
                agentDefault,
            );
            if (!resolved.ok && resolved.reason === "configuration_required" && assignment === undefined) {
                const entry = reg.agents.get(parentStore.header.id);
                if (entry !== undefined) {
                    resolved = await reg.requestMissingSubagentConfiguration(
                        entry,
                        {
                            description: effect.description,
                            ...(effect.model === undefined
                                ? {}
                                : { model: effect.model }),
                            ...(effect.reasoningEffort === undefined ? {} : {
                                reasoningEffort: effect.reasoningEffort,
                            }),
                            ...(agentDefault === undefined ? {} : { agentDefault }),
                        },
                        context,
                        signal,
                    );
                    policy = reg.options.readPolicy === undefined
                        ? { allowSelf: true }
                        : reg.options.readPolicy(parentStore.header.cwd);
                }
            }
            if (!resolved.ok) {
                return {
                    kind: "output",
                    output: assignment === undefined
                        ? resolved.error
                        : `Cannot start ${effect.agent} on Defaults -> ${assignment}: ${
                            resolved.reason === "configuration_required"
                                ? "no selectable models are assigned. Configure this assignment in /defaults."
                                : resolved.error
                        }`,
                    isError: true,
                };
            }
            if (signal.aborted) {
                const cancelled = cancelledSubagentConfiguration();
                return {
                    kind: "output",
                    output: cancelled.ok
                        ? "The waiting subagent launch was cancelled; no child started."
                        : cancelled.error,
                    isError: true,
                };
            }
            const parentProvider = providerRunningParent(reg, parentStore.header.id, context);
            child = await reg.createWithKind(
                {
                    workspace: parentStore.header.cwd,
                    ...(parentStore.header.contextAssemblyMode === undefined
                        ? {}
                        : {
                            startupProfile:
                                parentStore.header.contextAssemblyMode,
                        }),
                },
                "background",
                {
                    approvalMode: named?.approvalMode ?? context.approvalMode,
                    ...(named === undefined ? {} : { selectedAgent: named.snapshot }),
                    parentId: parentStore.header.id,
                    ...parentStore.inheritedFolders(),
                    ...(parentStore.header.readRoots === undefined
                        ? {}
                        : { readRoots: parentStore.header.readRoots }),
                    ...(parentStore.header.unattended === undefined
                        ? {}
                        : { unattended: parentStore.header.unattended }),
                    ...(parentStore.header.limits === undefined
                        ? {}
                        : { limits: parentStore.header.limits }),
                    ...(context.unavailableTools === undefined
                        ? {}
                        : { unavailableTools: context.unavailableTools }),
                    delegation: {
                        kind: "subagent",
                        parentId: parentStore.header.id,
                        models: subagentModelBoundary(policy, { ...context, provider: parentProvider }),
                    },
                    modelSettings: {
                        provider: resolved.provider ?? reg.defaultProvider,
                        model: resolved.model,
                        ...(resolved.reasoningEffort === undefined
                            ? {}
                            : { reasoningEffort: resolved.reasoningEffort }),
                    },
                },
            );
            const childEntry = reg.agents.get(child.id);
            if (childEntry === undefined) {
                child.close();
                throw new Error(`Async subagent ${child.id} was not registered`);
            }
            try {
                child.sendPrompt(effect.description, false, undefined, undefined, undefined, context.userWords ?? "");
            } catch (error) {
                child.close();
                throw error;
            }
            reg.trackAsyncSubagentTurn(child.id);
            if (resolved.notice !== undefined) {
                reg.spawnNotices.set(child.id, resolved.notice);
            }
            const started = asyncSubagentStartedText(child.id);
            return {
                kind: "output",
                output: resolved.notice === undefined
                    ? started
                    : `${resolved.notice}\n\n${started}`,
                isError: false,
                ...(resolved.substitutions === undefined
                        || resolved.substitutions.length === 0
                    ? {}
                    : { substitutions: resolved.substitutions }),
            };
        } finally {
            if (admission !== undefined) {
                await admission.releaseSubagentStart(parentStore.header.id);
            } else {
                const remaining =
                    (reg.startingBackgroundAgents.get(parentStore.header.id) ?? 1)
                    - 1;
                if (remaining === 0) {
                    reg.startingBackgroundAgents.delete(parentStore.header.id);
                } else {
                    reg.startingBackgroundAgents.set(parentStore.header.id, remaining);
                }
            }
        }
    }

/** The call's context can omit the provider, and the parent's selection can change while its turn runs. */
function providerRunningParent(
    reg: AgentRegistry,
    parentId: string,
    context: Parameters<ApplyToolEffect>[2],
): string {
    const selected = reg.agents.get(parentId)?.modelSettings;
    return context.provider
        ?? (selected?.model === context.model ? selected.provider : undefined)
        ?? reg.defaultProvider;
}

export async function messageSubagent(reg: AgentRegistry, parentStore: SessionStore, effect: MessageSubagentEffect): Promise<ToolOutput> {
        if (reg.subagentSessions !== undefined) {
            return reg.subagentSessions.messageSubagent(parentStore.header.id, effect);
        }
        return localMessageSubagent(reg, parentStore.header.id, effect);
    }

export async function localMessageSubagent(reg: AgentRegistry, parentId: string, effect: MessageSubagentEffect): Promise<ToolOutput> {
        const child = reg.agents.get(effect.subagentId);
        if (
            child === undefined
            || !isDirectAsyncChild(parentId, child.kind, child.parentId)
        ) {
            return {
                kind: "output",
                output: `Async subagent ${effect.subagentId} is not a child of this agent.`,
                isError: true,
            };
        }
        if (child.failure !== undefined || child.agent.closed) {
            return {
                kind: "output",
                output: `Async subagent ${effect.subagentId} is no longer running.`,
                isError: true,
            };
        }

        const releaseHeld = child.interruptPending === true
            || (child.resumeAsyncQueueOnMessage === true
                && child.agent.status === "idle" && child.agent.hasPendingTurn());
        try {
            child.agent.sendPrompt(effect.message, releaseHeld, undefined, undefined, undefined, effect.userWords ?? "");
        } catch (error) {
            if (error instanceof SessionBlockedError) {
                return {
                    kind: "output",
                    output: error.message,
                    isError: true,
                };
            }
            throw error;
        }
        if (child.interruptPending === true) child.followupAfterInterrupt = true;
        child.resumeAsyncQueueOnMessage = false;
        reg.trackAsyncSubagentTurn(effect.subagentId);
        return {
            kind: "output",
            output: `Message queued for async subagent ${effect.subagentId}.`,
            isError: false,
        };
    }

export async function closeSubagent(reg: AgentRegistry, callerId: string, effect: CloseSubagentEffect): Promise<ToolOutput> {
        try {
            const result = reg.subagentSessions === undefined
                ? await reg.closeDescendantTree(callerId, effect.subagentId)
                : await reg.subagentSessions.closeSubagent(callerId, effect.subagentId);
            return closeSubagentOutput({
                requested_subagent_id: effect.subagentId,
                closed: result.status === "closed",
                // The tool result has no busy reason.
                reason: result.status === "busy" ? "failed" : result.status,
                ...(result.status === "closed"
                    ? { session_retained: result.sessionRetained }
                    : {}),
            });
        } catch {
            return closeSubagentOutput({
                requested_subagent_id: effect.subagentId,
                closed: false,
                reason: "failed",
            });
        }
    }

export function trackAsyncSubagentTurn(reg: AgentRegistry, childId: string): void {
        const child = reg.agents.get(childId);
        const parentId = child?.parentId;
        const parent = parentId === undefined
            ? undefined
            : reg.agents.get(parentId);
        if (child?.kind !== "background" || parentId === undefined
            || (parent === undefined && reg.subagentSessions === undefined)) {
            return;
        }
        if (child.pendingAsyncTurns > 0) {
            return;
        }

        const attachment = child.agent.attach(child.agent.sequence);
        child.completed = false;
        child.interrupted = false;
        child.pendingAsyncTurns = 1;
        child.completionSequence += 1;
        reg.monitorAsyncSubagent(
            { id: parentId, ...(parent === undefined ? {} : { store: parent.store }) },
            child,
            attachment,
            child.completionSequence,
        );
    }

export function monitorAsyncSubagent(reg: AgentRegistry, parent: SubagentParent, childEntry: RegisteredAgentEntry, attachment: AgentAttachment, completionSequence: number): void {
        const childId = childEntry.agent.id;
        const deliveryTask = reg.deliverBackgroundResult(
            parent,
            childEntry,
            attachment,
            completionSequence,
        ).catch(async (error: unknown) => {
            const entry = reg.agents.get(childId);
            if (entry !== undefined) {
                entry.pendingCompletionDeliveries = Math.max(
                    0,
                    entry.pendingCompletionDeliveries - 1,
                );
                entry.failure = error;
                entry.agent.close();
            }
            const delivery = {
                id: `completion-failed:${childId}:${completionSequence}`,
                sourceAgentId: childId,
                content: `Async subagent result could not be saved: ${error instanceof Error ? error.message : String(error)}`,
                kind: "completion" as const,
            };
            if (reg.subagentSessions !== undefined) {
                await reg.subagentSessions.completionFailure(parent.id, delivery);
            } else {
                const entry = reg.agents.get(parent.id);
                if (entry !== undefined && !entry.agent.closed) {
                    entry.events.emit({ type: "task_notification", deliveryId: delivery.id, sourceAgentId: childId, content: delivery.content, kind: "completion" });
                }
            }
        });
        reg.deliveryTasks.add(deliveryTask);
        void deliveryTask.then(() => reg.deliveryTasks.delete(deliveryTask));
    }

export async function notifyParent(reg: AgentRegistry, childStore: SessionStore, effect: NotifyParentEffect): Promise<ToolOutput> {
        const child = reg.agents.get(childStore.header.id);
        const parentId = child?.parentId;
        if (child?.kind !== "background" || parentId === undefined) {
            return {
                kind: "output",
                output: "This agent has no parent to notify.",
                isError: true,
            };
        }

        const agentName = subagentAgentName(childStore);
        const delivery = {
            id: `attention:${childStore.header.id}:${randomUUID()}`,
            sourceAgentId: childStore.header.id,
            content: effect.message,
            kind: "attention" as const,
            ...(agentName === undefined ? {} : { agentName }),
        };
        if (reg.subagentSessions !== undefined) {
            if (!await reg.subagentSessions.notifyParent(parentId, delivery)) {
                return { kind: "output", output: "The parent agent is unavailable.", isError: true };
            }
        } else {
            const parent = reg.agents.get(parentId);
            if (parent === undefined || parent.agent.closed || parent.agent.failed) {
                return { kind: "output", output: "The parent agent is unavailable.", isError: true };
            }
            await recordDeliveryAndNotify(parent.store, parent.events, delivery);
            parent.agent.triggerDeliveryTurn();
        }
        return {
            kind: "output",
            output: "Parent agent notified.",
            isError: false,
        };
    }

export async function deliverBackgroundResult(reg: AgentRegistry, parent: SubagentParent, childEntry: RegisteredAgentEntry, attachment: AgentAttachment, completionSequence: number): Promise<void> {
        const childId = childEntry.agent.id;
        const childAgentName = subagentAgentName(childEntry.store);
        let content = "Async subagent failed before producing a summary.";
        let failed = true;
        const approvals = new Map<string, AbortController>();
        const approvalTools = new Map<string, string>();
        const closedRequests = new Set<string>();
        const approvalTasks = new Set<Promise<void>>();
        let continueMonitoring = false;
        let interrupted = false;
        const previousDelivery = childEntry.completionDeliveryTail;
        let finishDelivery!: () => void;
        childEntry.completionDeliveryTail = new Promise<void>((resolve) => { finishDelivery = resolve; });
        let finished = false;
        const finish = (): void => {
            if (finished) return;
            finished = true;
            finishDelivery();
        };
        try {
        try {
            while (true) {
                const update = await attachment.receive();
                if (
                    update.type === "ui_request"
                    && isToolApprovalUiRequestUpdate(update)
                ) {
                    const controller = new AbortController();
                    approvals.set(update.requestId, controller);
                    approvalTools.set(update.requestId, update.request.toolCall.name);
                    const relay = (async () => {
                        const parentEntry = reg.agents.get(parent.id);
                        let outcome: ChildApprovalRelayOutcome = { decision: "deny", timedOut: false };
                        try {
                            const child = reg.agents.get(childId);
                            const task = await firstUserTask(child?.store) ?? "Background task";
                            if (!controller.signal.aborted) {
                                outcome = reg.subagentSessions !== undefined
                                    ? await reg.subagentSessions.childApproval(parent.id, update, childId, task, controller.signal)
                                    : parentEntry === undefined ? outcome : await reg.relayChildToolApproval(parentEntry, update, childId, task, controller.signal);
                            }
                        } catch {
                            outcome = { decision: "deny", timedOut: false };
                        }
                        if (controller.signal.aborted) outcome = { decision: "deny", timedOut: outcome.timedOut };
                        // Prefer the child's own request state; its close update may still be queued.
                        const childWaiting = childEntry.inbound?.ownsUiRequest(update.requestId)
                            ?? !closedRequests.has(update.requestId);
                        if (outcome.timedOut && childWaiting) {
                            await deliverApprovalTimeoutNotice(reg, parent.id, childId, update.requestId, update.request.toolCall.name, parentEntry, childAgentName);
                        }
                        attachment.send({
                            type: "ui_response",
                            requestId: update.requestId,
                            response: { type: "tool_approval", decision: outcome.decision },
                        });
                    })();
                    approvalTasks.add(relay);
                    void relay.finally(() => {
                        if (approvals.get(update.requestId) === controller) approvals.delete(update.requestId);
                        approvalTools.delete(update.requestId);
                        closedRequests.delete(update.requestId);
                        approvalTasks.delete(relay);
                    }).catch(() => {});
                }
                if (update.type === "ui_request_closed") {
                    if (approvals.has(update.requestId)) closedRequests.add(update.requestId);
                    // An unattended child with no answer wait is already answered by the host; its card still goes to the parent.
                    const unattended = childEntry.store.header.unattended;
                    const hostAnswered = unattended !== undefined
                        && unattended.answerTimeoutMs === undefined
                        && update.cause === undefined;
                    if (!hostAnswered) approvals.get(update.requestId)?.abort();
                    if (update.cause === "timeout") {
                        const tool = approvalTools.get(update.requestId);
                        if (tool !== undefined) {
                            await deliverApprovalTimeoutNotice(reg, parent.id, childId, update.requestId, tool, undefined, childAgentName);
                        }
                    }
                }
                if (update.type === "turn_finished") {
                    failed = update.outcome !== undefined;
                    const entry = reg.agents.get(childId);
                    if (entry === undefined) {
                        break;
                    }
                    const pendingTurn = entry.agent.hasPendingTurn();
                    if (!failed && pendingTurn) {
                        continue;
                    }
                    interrupted = update.outcome === "aborted";
                    continueMonitoring = interrupted && entry.followupAfterInterrupt === true;
                    entry.interruptPending = false;
                    entry.followupAfterInterrupt = false;
                    entry.interrupted = interrupted && !continueMonitoring;
                    entry.resumeAsyncQueueOnMessage = failed && pendingTurn && !continueMonitoring;
                    entry.pendingAsyncTurns = continueMonitoring ? 1 : 0;
                    entry.pendingCompletionDeliveries += 1;
                    break;
                }
            }
            if (interrupted) content = "Async subagent was interrupted; its session remains available.";
            const childStore = reg.agents.get(childId)?.store;
            const summary = interrupted ? undefined : await lastAssistantText(childStore);
            if (summary !== undefined && summary.length > 0) {
                content = summary;
            } else {
                failed = true;
            }

        } catch {
            failed = true;
            if (reg.agents.get(childId) === childEntry && childEntry.pendingAsyncTurns > 0) {
                childEntry.pendingAsyncTurns = 0;
                childEntry.pendingCompletionDeliveries += 1;
            }
        } finally {
            for (const controller of approvals.values()) controller.abort();
            await Promise.allSettled(approvalTasks);
            if (!continueMonitoring) attachment.detach();
        }
        await previousDelivery;
        if (
            reg.suppressedCompletionDeliveries.has(childEntry)
            || (parent.store !== undefined && reg.closingCompletionRecipients.has(parent.store))
            || (reg.subagentSessions !== undefined && await reg.subagentSessions.parentClosing(parent.id))
        ) {
            childEntry.pendingAsyncTurns = 0;
            childEntry.pendingCompletionDeliveries = 0;
            if (continueMonitoring) attachment.detach();
            return;
        }
        reg.options.onSubagentFinished?.({
            type: "subagent_finished",
            parentSessionId: parent.id,
            subagentId: childId,
            workspace: childEntry.store.header.cwd,
            background: true,
            outcome: failed ? "error" : "completed",
            text: content,
        });
        const substitution = reg.spawnNotices.get(childId);
        if (substitution !== undefined) {
            content = `${substitution}\n\n${content}`;
        }
        const agentName = subagentAgentName(childEntry.store);
        const delivery = {
            id: completionSequence === 1
                ? `completion:${childId}`
                : `completion:${childId}:${completionSequence}`,
            sourceAgentId: childId,
            content,
            kind: "completion" as const,
            ...(agentName === undefined ? {} : { agentName }),
        };
        let recorded: boolean;
        if (reg.subagentSessions !== undefined) {
            recorded = await reg.subagentSessions.deliverCompletion(parent.id, delivery) === "recorded";
        } else {
            const parentEvents = reg.agents.get(parent.id)?.events;
            if (parent.store === undefined) throw new Error("Parent session store is unavailable");
            recorded = parentEvents === undefined
                ? await parent.store.recordDelivery(delivery)
                : await recordDeliveryAndNotify(parent.store, parentEvents, delivery);
        }
        const entry = reg.agents.get(childId);
        if (entry !== undefined) {
            entry.pendingCompletionDeliveries = Math.max(
                0,
                entry.pendingCompletionDeliveries - 1,
            );
            if (
                entry.failure === undefined
                && entry.pendingAsyncTurns === 0
                && entry.pendingCompletionDeliveries === 0
                && entry.completionSequence === completionSequence
            ) {
                entry.completed = true;
            }
        }
        if (recorded) {
            const parentAgent = reg.agents.get(parent.id)?.agent;
            if (reg.subagentSessions === undefined && parentAgent !== undefined && !parentAgent.closed && !parentAgent.failed) {
                parentAgent.triggerDeliveryTurn();
            }
        }
        } finally {
            finish();
        }
        if (continueMonitoring) {
            childEntry.completionSequence += 1;
            await deliverBackgroundResult(reg, parent, childEntry, attachment, childEntry.completionSequence);
        }
    }

/** The agent a subagent's durable selection names; the default agent is not a named agent. */
export function subagentAgentName(store: SessionStore | undefined): string | undefined {
    const name = store?.selectedAgent()?.name;
    return name === undefined || name === DEFAULT_AGENT.name ? undefined : name;
}

async function firstUserTask(store: SessionStore | undefined): Promise<string | undefined> {
    const head = store?.activeHeadId();
    if (store === undefined || head === null || head === undefined) return undefined;
    for await (const entry of store.walkMessageBranch(head)) {
        if (entry.message.role === "user") {
            return entry.message.content.filter((block) => block.type === "text").map((block) => block.text).join("\n");
        }
    }
    return undefined;
}

async function lastAssistantText(store: SessionStore | undefined): Promise<string | undefined> {
    const head = store?.activeHeadId();
    if (store === undefined || head === null || head === undefined) return undefined;
    for await (const entry of store.walkMessageAncestors(head)) {
        if (entry.message.role === "assistant") {
            return entry.message.content.filter((block) => block.type === "text").map((block) => block.text).join("\n").trim();
        }
    }
    return undefined;
}

export async function relayChildToolApproval(reg: AgentRegistry, parent: RegisteredAgentEntry, update: ToolApprovalUiRequestUpdate, sourceAgentId: string, sourceTask: string, signal?: AbortSignal, timeoutMs: number = CHILD_TOOL_APPROVAL_TIMEOUT_MS): Promise<ChildApprovalRelayOutcome> {
        const { registerChildApprovalRelay } = await import("./approval-relay.ts");
        const inbound = parent.workerOwnerRouter ?? parent.inbound;
        const pendingLimit = denialApprovalLimitForRequest(update.request);
        let unregister: (() => void) | undefined;
        try {
        const result = await inbound?.requestToolApproval(
            update.request.toolCall,
            update.request.reason,
            {
                timeoutMs,
                onRequestId: (parentRequestId) => {
                    if (inbound === undefined) return;
                    unregister = registerChildApprovalRelay(reg, parent.agent.id, sourceAgentId, update.requestId, {
                        parentRequestId,
                        router: inbound,
                        request: update.request,
                    });
                },
                sourceAgentId,
                sourceTask,
                ...(update.request.restrictedChoices === true ? { restrictedChoices: true as const } : {}),
                ...(update.request.allowNotes === false ? { allowNotes: false as const } : {}),
                ...(update.request.review === undefined ? {} : { review: update.request.review }),
                ...(pendingLimit === undefined ? {} : { pendingLimit }),
                ...(update.request.workspace === undefined
                    ? {}
                    : { workspace: update.request.workspace }),
                ...(update.request.chat === true ? { chat: true as const } : {}),
                ...(signal === undefined ? {} : { signal }),
            },
            update.request.warning,
        );
        return {
            decision: result?.behavior === "allow" ? "allow_once" : "deny",
            timedOut: result?.behavior === "deny" && result.cause === "timeout",
        };
        } finally {
            unregister?.();
        }
    }

async function deliverApprovalTimeoutNotice(reg: AgentRegistry, parentId: string, childId: string, requestId: string, tool: string, localParent?: RegisteredAgentEntry, agentName?: string): Promise<void> {
    const delivery = {
        id: `attention:approval-timeout:${childId}:${requestId}`,
        sourceAgentId: childId,
        kind: "attention" as const,
        content: `Subagent ${childId} could not run ${tool}: nobody answered the approval within 60 seconds. It is continuing without it.`,
        ...(agentName === undefined ? {} : { agentName }),
    };
    try {
        if (localParent === undefined && reg.subagentSessions !== undefined) {
            await reg.subagentSessions.notifyParent(parentId, delivery);
            return;
        }
        const parent = localParent ?? reg.agents.get(parentId);
        if (parent === undefined || parent.agent.closed || parent.agent.failed) return;
        if (await recordDeliveryAndNotify(parent.store, parent.events, delivery)) {
            parent.agent.triggerDeliveryTurn();
        }
    } catch {
        // The parent may close while the approval is pending.
    }
}

export function trackDelivery(reg: AgentRegistry, task: Promise<void>): void {
        reg.deliveryTasks.add(task);
        void task.then(() => reg.deliveryTasks.delete(task));
    }
