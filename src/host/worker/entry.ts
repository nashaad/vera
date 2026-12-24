
import { createInProcessChannel } from "../../engine/message-channel.ts";
import { veraRuntimeDirectory } from "../../profile-paths.ts";
import { runHeadlessLoop } from "../../engine/run-turn.ts";
import { sessionScratchDir } from "../../session-scratch.ts";
import type { InboundCommandRouter } from "../../engine/inbound-command-router.ts";
import { isChildToolApprovalSettlement } from "../agent-registry/subagent-services.ts";
import type { ModelRequestEvent } from "../../engine/events.ts";
import type { ManagedProcessRegistry } from "../../tools/process-runtime.ts";
import { clearCutHaltWhenIdle } from "../cut-release.ts";
import type { AgentUpdate } from "../../engine/protocol.ts";
import type { EngineCommand } from "../../engine/timeline-control.ts";
import { isStopCause, type ModelAdapter } from "../../model/types.ts";
import { offerInterruptingTurnMessage, offerTurnMessage } from "../../engine/turn-message-slot.ts";
import { createJsonPipe, type JsonPipe } from "./pipe.ts";
import { startWorkerExtensions } from "./extensions.ts";
import {
    failingWorkerAdapter,
    workerAdapterWithMiddleware,
    workerModelContext,
    workerProvider,
} from "./middleware.ts";
import { createRemoteHostBoundary } from "./remote-boundary.ts";
import type { WorkerAdapterSpec, WorkerStartNotification } from "./start.ts";
import { installLiveProcess } from "../../live-process.ts";
import { createHostLogger, defaultHostLogPath, type HostLog } from "../host-log.ts";
import { SandboxManager } from "../../sandbox/manager.ts";
import {
    defaultVeraConfigPath,
    sandboxConfigOf,
    searchToolOptionsOf,
    startingVeraConfig,
} from "../../config.ts";
import { createLiveEffectiveVeraConfigReader } from "../../config/live-effective.ts";
import {
    createSessionBlockLatch,
    type SessionBlockLatch,
} from "../session-block-latch.ts";

const HOST_LOSS_CLEANUP_GRACE_MS = 2_000;

export async function runWorker(
    input: NodeJS.ReadableStream,
    output: NodeJS.WritableStream,
): Promise<"finished" | "disconnected"> {
    let start: ((message: WorkerStartNotification) => void) | undefined;
    const started = new Promise<WorkerStartNotification>((resolve) => {
        start = resolve;
    });
    const pendingHost: unknown[] = [];
    let acceptHostNotification = (body: unknown): void => {
        pendingHost.push(body);
    };
    const pending: EngineCommand[] = [];
    let deliverCommand = (command: EngineCommand): void => {
        pending.push(command);
    };
    const pendingBlockControl: unknown[] = [];
    let blockControl = (body: unknown): void => {
        pendingBlockControl.push(body);
    };
    let blockLatch: SessionBlockLatch | undefined;
    let currentModelRequest = (): ModelRequestEvent | undefined => undefined;
    let processOwnerId: string | undefined;
    let stopRunningTurn = (_turnsSeen: unknown): boolean => false;
    let turnsFinished = 0;

    const pipe: JsonPipe = createJsonPipe({ input, output }, {
        async onRequest(body: unknown): Promise<unknown> {
            const request = body as {
                method?: string;
                ownerId?: unknown;
                processId?: unknown;
                action?: unknown;
                input?: unknown;
                turnsFinished?: unknown;
            };
            if (request.method === "session.settleToolApproval") {
                if (!isChildToolApprovalSettlement(request.input)) throw new Error("Invalid approval settlement request");
                return inbound?.settleToolApproval(request.input.requestId, request.input.result) ?? false;
            }
            if (request.method === "session.stopTurn") return stopRunningTurn(request.turnsFinished);
            if (request.method === "session.currentModelRequest") return currentModelRequest() ?? null;
            if (request.method === "process.background") {
                if (cleanupProcesses === undefined || request.ownerId !== processOwnerId || typeof request.ownerId !== "string") {
                    throw new Error("The session process registry is unavailable.");
                }
                if (request.action === "list") return cleanupProcesses.listBackground(request.ownerId);
                if (typeof request.processId !== "string") throw new Error("Invalid process id.");
                if (request.action === "read") return cleanupProcesses.readBackground(request.ownerId, request.processId) ?? null;
                if (request.action === "stop") return await cleanupProcesses.stopBackground(request.ownerId, request.processId) ?? null;
                throw new Error("Invalid background process action.");
            }
            throw new Error(`The worker does not answer ${request.method}`);
        },
        onNotification(body: unknown): void {
            const message = body as { readonly method?: string };
            if (message.method === "worker.start") {
                start?.(body as WorkerStartNotification);
                return;
            }
            if (
                message.method === "session.confirmBlock"
                || message.method === "session.release"
                || message.method === "session.cut"
                || message.method === "session.offerTurnMessage"
                || message.method === "session.interruptTurnMessage"
            ) {
                blockControl(body);
                return;
            }
            if (message.method === "client.command") {
                deliverCommand(
                    (body as { readonly command: EngineCommand }).command,
                );
                return;
            }
            acceptHostNotification(body);
        },
    });

    let inbound: InboundCommandRouter | undefined;
    let cleanupSandbox: SandboxManager | undefined;
    let cleanupExtensions: (() => Promise<void>) | undefined;
    let hasPendingExtensionActivation: (() => boolean) | undefined;
    let startingExtensions: ReturnType<typeof startWorkerExtensions> | undefined;
    let cleanupProcesses: ManagedProcessRegistry | undefined;
    let hostDisconnected = false;
    const cleanupOnDisconnect = pipe.closed.then(async () => {
        hostDisconnected = true;
        const pendingActivation = hasPendingExtensionActivation?.() === true;
        await Promise.allSettled([
            () => inbound?.halt("The host disconnected"),
            () => blockLatch?.close(),
            () => cleanupProcesses?.close(),
            () => cleanupExtensions?.(),
            () => startingExtensions?.then(() => undefined),
            () => pendingActivation
                ? new Promise<void>((resolve) => setTimeout(resolve, HOST_LOSS_CLEANUP_GRACE_MS))
                : undefined,
            () => cleanupSandbox?.dispose(),
        ].map((close) => Promise.resolve().then(close)));
    });

    const run = async (): Promise<void> => {
        const options = await started;
        if (hostDisconnected) return;
        const hostLog: HostLog = createHostLogger({
            path: defaultHostLogPath(options.home),
        });
        const readWorkerConfig = createLiveEffectiveVeraConfigReader({
            ...startingVeraConfig(),
            permission_rules: [{ name: "config_unavailable", when: {}, then: "deny" }],
        }, { path: defaultVeraConfigPath(options.home) });
        const sandbox = new SandboxManager({
            config: () => sandboxConfigOf(readWorkerConfig()),
            permissionRules: () => readWorkerConfig().permission_rules ?? [],
            log: hostLog,
            veraSocketFolder: veraRuntimeDirectory(process.env, options.home),
        });
        cleanupSandbox = sandbox;
        let failure: string | undefined;
        let failureError: Error | undefined;
        startingExtensions = startWorkerExtensions(
            options.extensions,
            options.home,
            (close, hasPendingActivation) => {
                cleanupExtensions = close;
                hasPendingExtensionActivation = hasPendingActivation;
            },
        );
        const extensionStart = await startingExtensions;
        const extensions = extensionStart.registry;
        if (hostDisconnected) {
            await extensions?.close();
            return;
        }
        const activationFailure = extensionStart.activationFailure;
        if (extensionStart.startFailure !== undefined) {
            failureError = extensionStart.startFailure;
            failure = failureError.message.trim() || "Resident agent stopped unexpectedly";
        }
        let replicaDiverged: (error: Error) => void = () => {};
        const replicaFailure = new Promise<never>((_resolve, reject) => {
            replicaDiverged = reject;
        });
        replicaFailure.catch(() => {});
        if (failure === undefined) {
            try {
                const adapter = activationFailure === undefined
                    ? await loadAdapter(options.adapter)
                    : failingWorkerAdapter(activationFailure, options.model);
                if (hostDisconnected) return;
                const sessionId = options.session.header.id;
                processOwnerId = typeof sessionId === "string" ? sessionId : undefined;
                if (
                    options.blockedDirectory !== undefined
                    && typeof sessionId === "string"
                ) {
                    blockLatch = createSessionBlockLatch({
                        directory: options.blockedDirectory,
                        sessionId,
                        onLatched: (reason) => inbound?.halt(reason),
                        onReleased: () => inbound?.clearHalt(),
                    });
                }
                const latch = blockLatch;
                // The engine asks before each step; a cut holds until its turn has ended.
                let cutHold: string | undefined;
                const haltCheck = (): string | undefined => latch?.check() ?? cutHold;
                const remote = createRemoteHostBoundary({
                    pipe,
                    sandbox,
                    haltCheck,
                    onReplicaDiverged: (error) => replicaDiverged(error),
                    session: options.session,
                    offers: options.offers,
                    capabilities: options.capabilities,
                    state: options.state,
                    ...(extensions === undefined
                        ? {}
                        : { localExtensionTools: extensions.tools() }),
                    ...(options.extensionToolDefinitions === undefined
                        ? {}
                        : {
                            extensionToolDefinitions:
                                options.extensionToolDefinitions,
                        }),
                    ...(options.compaction === undefined
                        ? {}
                        : { compaction: options.compaction }),
                    ...(options.toolResults === undefined
                        ? {}
                        : { toolResults: options.toolResults }),
                    onInboundReady: (ready) => {
                        inbound = ready;
                        if (hostDisconnected) {
                            ready.halt("The host disconnected");
                            return;
                        }
                        const reason = latch?.check();
                        if (reason !== undefined) ready.halt(reason);
                    },
                });
                currentModelRequest = () => remote.boundary.owned.eventBus?.currentModelRequest();
                cleanupProcesses = remote.boundary.owned.processRegistry;
                blockControl = (body: unknown): void => {
                    const message = body as {
                        readonly method: string;
                        readonly requestId: string;
                        readonly reason?: unknown;
                        readonly stopCause?: unknown;
                        readonly message?: { readonly text?: unknown; readonly transcript?: unknown; readonly deadlineAt?: unknown };
                    };
                    if (message.method === "session.offerTurnMessage" || message.method === "session.interruptTurnMessage") {
                        const value = message.message;
                        const accepted = inbound !== undefined
                            && typeof value?.text === "string"
                            && typeof value.transcript === "string"
                            && (message.method === "session.offerTurnMessage"
                                ? offerTurnMessage(inbound, { text: value.text, transcript: value.transcript })
                                : typeof value.deadlineAt === "number"
                                    && offerInterruptingTurnMessage(inbound, { text: value.text, transcript: value.transcript }, value.deadlineAt));
                        pipe.notify({ method: "session.turnMessageAck", requestId: message.requestId, accepted });
                        return;
                    }
                    if (message.method === "session.confirmBlock") {
                        pipe.notify({
                            method: "session.latched",
                            requestId: message.requestId,
                            latched: latch !== undefined && latch.check() !== undefined,
                        });
                        return;
                    }
                    if (message.method === "session.cut") {
                        // A held block keeps its own halt; clearing it here would release the session.
                        const held = latch !== undefined && latch.check() !== undefined;
                        const router = inbound;
                        const reason = message.reason;
                        const stopCause = message.stopCause;
                        const ok = router !== undefined
                            && !held
                            && typeof reason === "string"
                            && (stopCause === undefined || isStopCause(stopCause));
                        if (ok) {
                            cutHold = reason;
                            router.halt(reason, stopCause);
                            void clearCutHaltWhenIdle(router, () => latch?.check() !== undefined)
                                .then(() => {
                                    cutHold = undefined;
                                });
                        }
                        pipe.notify({ method: "session.cutAck", requestId: message.requestId, ok });
                        return;
                    }
                    latch?.release();
                    pipe.notify({
                        method: "session.released",
                        requestId: message.requestId,
                    });
                };
                // Checked and aborted in one step, so no later turn can start in between.
                // A higher count means the turn the host meant has ended.
                stopRunningTurn = (turnsSeen) =>
                    turnsFinished === turnsSeen && inbound?.abortRunningTurn() === true;
                for (const body of pendingBlockControl.splice(0)) {
                    blockControl(body);
                }
                acceptHostNotification = remote.acceptNotification;
                for (const body of pendingHost.splice(0)) {
                    acceptHostNotification(body);
                }

                const channel = createInProcessChannel();
                const client = channel.client as unknown as {
                    send(message: EngineCommand): void;
                };
                deliverCommand = (command: EngineCommand): void => {
                    client.send(command);
                };
                for (const command of pending.splice(0)) {
                    deliverCommand(command);
                }
                forwardUpdates(channel.client as unknown as {
                    receive(): Promise<AgentUpdate>;
                }, pipe, () => turnsFinished += 1);

                await Promise.race([
                    runHeadlessLoop(
                        channel.engine as never,
                        activationFailure === undefined
                            ? workerAdapterWithMiddleware(
                                adapter,
                                extensions?.modelMiddleware() ?? [],
                                {
                                    session: options.session,
                                    provider: workerProvider(options.adapter),
                                    events: remote.boundary.owned.eventBus,
                                    inbound: () => inbound,
                                },
                            )
                            : adapter,
                        options.model,
                        options.reasoningEffort,
                        options.data,
                        {
                            scratchDir: sessionScratchDir(remote.boundary.owned.sessionStore!.header.id, options.home),
                            readToolOptions: () => {
                                return searchToolOptionsOf(readWorkerConfig());
                            },
                        },
                        remote.boundary,
                    ),
                    replicaFailure,
                ]);
            } catch (error) {
                failureError = error instanceof Error ? error : new Error(String(error));
                failure = failureError.message.trim() || "Resident agent stopped unexpectedly";
            }
        }
        blockLatch?.close();
        await extensions?.close();
        await sandbox.dispose();
        if (failure !== undefined && failureError !== undefined) {
            hostLog({
                type: "resident_agent_failed",
                level: "error",
                session_id: options.session.header.id,
                message: failure,
                stack: failureError.stack ?? new Error(failure).stack,
            });
        }
        pipe.notify({
            method: "worker.finished",
            ...(failure === undefined ? {} : { error: failure }),
        });
    };

    const result = await Promise.race([
        run().then(() => "finished" as const),
        pipe.closed.then(() => "disconnected" as const),
    ]);
    if (result === "finished") return result;

    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
        await Promise.race([
            cleanupOnDisconnect,
            new Promise<void>((resolve) => {
                timer = setTimeout(resolve, HOST_LOSS_CLEANUP_GRACE_MS);
            }),
        ]);
    } finally {
        if (timer !== undefined) clearTimeout(timer);
    }
    return "disconnected";
}

function forwardUpdates(
    client: { receive(): Promise<AgentUpdate> },
    pipe: JsonPipe,
    onTurnFinished: () => void,
): void {
    void (async () => {
        for (;;) {
            const update = await client.receive();
            if (update.type === "turn_finished") onTurnFinished();
            pipe.notify({ method: "client.update", update });
        }
    })();
}

async function loadAdapter(spec: WorkerAdapterSpec): Promise<ModelAdapter> {
    const module = spec.module === "vera:worker-adapter"
        ? await import("./adapter.ts") as Record<string, unknown>
        : await import(spec.module) as Record<string, unknown>;
    const name = spec.export ?? "default";
    const factory = module[name];
    if (typeof factory !== "function") {
        throw new Error(
            `${spec.module} has no adapter factory named ${name}`,
        );
    }
    return await (factory as (options: unknown) => Promise<ModelAdapter>)(
        spec.options,
    );
}

export async function runWorkerEntrypoint(): Promise<void> {
    installLiveProcess("worker");
    const result = await runWorker(process.stdin, process.stdout);
    if (result === "finished") {
        await new Promise<void>((resolve) => {
            process.stdout.write("", () => resolve());
        });
    }
    process.exit(0);
}

if (import.meta.main) {
    await runWorkerEntrypoint();
}
