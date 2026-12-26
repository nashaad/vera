import { RendererControlState } from "@opentui/core";
import { isToolApprovalUiRequestUpdate, isUserQuestionUiRequestUpdate } from "../../../src/engine/protocol.ts";
import { stopWaitCardUpdate } from "../stop-wait.ts";
import { HOST_CAPABILITY_AGENT_ATTACHMENT_RELEASE } from "../../../src/host/capabilities.ts";
import type { AttachmentReleasePolicy } from "../../../src/host/protocol.ts";
import { HostReplacementBusyError } from "../../../src/host/discovery.ts";
import { HostBuildChangedError } from "../../../src/host/reconnecting-agent-client.ts";
import { HostConnectionClosedError } from "../../../src/host/connection.ts";
import { InstalledBuildChangedError, installedBuildChangedMessage, installedBuildMismatch } from "../installed-build.ts";
import { restoreRawInput } from "../terminal-restore.ts";
import type { TuiAgentClient } from "../agent-client.ts";
import { createHomeClient, isHomeClient } from "../home-client.ts";
import { isJsonlViewClient, isWorkerFreeClient } from "../jsonl-view-client.ts";
import { SESSION_SWITCH_TIMEOUT_MS, closeSessionFailure, currentDraft, disconnectedRecoveryHint, reconnectBusyMessage, renderState, switchToClient } from "../main.ts";
import { focusedUiRequest } from "../main/agents-dials.ts";
import { sendCommand } from "../main/extension-bridge.ts";
import { requestSessionSettings } from "./diagnostics-ops.ts";
import { refreshHomeSessions } from "./session-ops.ts";
import type { TuiSessionLeaveDisposition, TuiSessionLeaveResult } from "../session-lifecycle.ts";
import { appendTuiDiagnostic, appendTuiError, appendTuiNotice, failTuiConnection, type TuiState } from "../state.ts";
import type { TuiTimelinePickerTransition } from "../timeline-picker.ts";
import type { TuiRuntime } from "./runtime.ts";
import { ReconnectBudget } from "./reconnect-budget.ts";
import { createReconnectBoot } from "./reconnect-boot.ts";
import { hasLiveQueueRecall, blockQueueRecallDeparture, markPendingQueueRecallsUnknown } from "./queue-recall.ts";
import { forEachSideComposerContext, mainComposerContext } from "./composer-context.ts";
import { releaseDroppedImage, restorePromptOrigin } from "./prompt-routing.ts";

export function activeOverlayFocus(rt: TuiRuntime): (() => void) | undefined {
    if (rt.reconnectBootQuestion !== undefined) {
        return () => rt.questionView.focus();
    }
    if (rt.dialStrip !== undefined) {
        return () => rt.dialCard.focus();
    }
    if (rt.sessionCloseConfirm !== undefined) {
        return () => rt.settingsPickerView.focus();
    }
    const uiRequest = focusedUiRequest(rt)
        ?? stopWaitCardUpdate(rt.stopWait, rt.stopWaitCard);
    if (
        uiRequest !== undefined
        && isToolApprovalUiRequestUpdate(uiRequest)
    ) {
        return () => rt.approvalView.focus();
    }
    if (
        uiRequest !== undefined
        && isUserQuestionUiRequestUpdate(uiRequest)
    ) {
        return () => rt.questionView.focus();
    }
    if (rt.experimentalTuiHost.hasModal()) {
        return () => rt.experimentalTuiHost.focus();
    }
    if (rt.timelinePicker !== undefined) {
        return () => rt.timelinePickerView.focus();
    }
    if (rt.namePrompt !== undefined) {
        return () => rt.namePromptView.focus();
    }
    if (rt.commandPalette !== undefined) {
        return () => rt.commandPaletteView.focus();
    }
    if (rt.modelSwitcher !== undefined) {
        return () => rt.modelSwitcherView.focus();
    }
    if (rt.workTab !== undefined) {
        return () => rt.workTabView.box.focus();
    }
    if (rt.searchOverlay !== undefined) {
        return () => rt.searchOverlayView.focus();
    }
    if (rt.help !== undefined) {
        return () => rt.helpView.focus();
    }
    if (rt.onboardingWizard !== undefined) {
        return () => rt.onboardingWizardView.focus();
    }
    if (rt.doctorDialog !== undefined) {
        return () => rt.doctorDialogView.focus();
    }
    if (rt.animationsPreviewOpen) {
        return () => rt.animationsPreviewView.box.focus();
    }
    if (rt.extensionsDialog !== undefined) {
        return () => rt.extensionsDialogView.focus();
    }
    if (rt.documentDialog !== undefined) {
        return () => rt.documentDialogView.focus();
    }
    if (rt.diagnosticsDialog !== undefined) {
        return () => rt.diagnosticsDialogView.focus();
    }
    if (rt.confirmingFullAccess) {
        return () => rt.permissionsConfirmView.box.focus();
    }
    if (rt.admissionDialog !== undefined) {
        return () => rt.admissionDialogView.box.focus();
    }
    if (rt.sessionTrashCandidate !== undefined) {
        return () => rt.sessionTrashConfirmView.box.focus();
    }
    if (rt.providerForgetCandidate !== undefined) {
        return () => rt.providerForgetConfirmView.box.focus();
    }
    if (rt.overridesConfirm !== undefined) {
        return () => rt.overridesResetConfirmView.box.focus();
    }
    if (rt.requestOptionsEditor !== undefined) {
        return () => rt.requestOptionsEditorView.focus();
    }
    if (rt.providerForm !== undefined) {
        return () => rt.providerFormView.focus();
    }
    if (rt.secretPrompt !== undefined) {
        return () => rt.secretPromptView.focus();
    }
    if (rt.settingsPicker !== undefined) {
        return () => rt.settingsPickerView.focus();
    }
    if (rt.preferencesList !== undefined) {
        return () => rt.preferencesListView.box.focus();
    }
    if (rt.footerEditor !== undefined) {
        return () => rt.footerEditorView.box.focus();
    }
    if (rt.standingNudges !== undefined) {
        return () => rt.standingNudgesView.focus();
    }
    if (rt.extensionsList !== undefined) {
        return () => rt.extensionsListView.focus();
    }
    return undefined;
}

export function focusActiveSurface(rt: TuiRuntime): void {
    const overlay = activeOverlayFocus(rt);
    const surface = overlay !== undefined
        ? "overlay"
        : rt.sidebar.isFocused()
        ? "sidebar_composer"
        : isHomeClient(rt.client) && !rt.homeCommandMode
        ? "home"
        : isJsonlViewClient(rt.client) && !rt.jsonlCommandMode
        ? "resume_overlay"
        : isJsonlViewClient(rt.client)
        ? "jsonl_command"
        : "main_composer";
    if (
        overlay === undefined
        && (!isWorkerFreeClient(rt.client) || rt.jsonlCommandMode || rt.homeCommandMode)
        && rt.composer.focused
        && rt.recordedFocusSurface === surface
    ) {
        return;
    }
    rt.composer.blur();
    rt.recordedFocusSurface = surface;
    if (overlay !== undefined) {
        overlay();
        rt.flightRecorder?.record({ type: "focus_changed", surface });
        return;
    }
    if (isHomeClient(rt.client) && !rt.homeCommandMode) {
        rt.homeView.box.focus();
        rt.flightRecorder?.record({ type: "focus_changed", surface });
        return;
    }
    if (isJsonlViewClient(rt.client) && !rt.jsonlCommandMode) {
        rt.resumeOverlay.box.focus();
        rt.flightRecorder?.record({ type: "focus_changed", surface });
        return;
    }
    rt.composer.focus();
    rt.flightRecorder?.record({ type: "focus_changed", surface });
}

export function activeFlightSurface(rt: TuiRuntime): string {
    if (activeOverlayFocus(rt) !== undefined) return "overlay";
    if (isHomeClient(rt.client)) return "home";
    if (isJsonlViewClient(rt.client)) {
        return rt.jsonlCommandMode ? "jsonl_command" : "resume_overlay";
    }
    return rt.sidebar.isFocused() ? "sidebar_composer" : "main_composer";
}

export function applyTimelineTransition(rt: TuiRuntime, 
    transition: TuiTimelinePickerTransition,
): void {
    rt.timelinePicker = transition.state;
    if (transition.composerText !== undefined) {
        rt.composer.setComposerText(transition.composerText);
    }
    if (transition.command !== undefined) {
        sendCommand(rt, transition.command);
    }
    if (transition.forkBoundaryId !== undefined) {
        beginFork(rt, transition.forkBoundaryId);
        return;
    }
    if (rt.timelinePicker === undefined) {
        rt.timelinePickerView.box.visible = false;
        if (rt.pendingUiRequest === undefined) {
            rt.composer.focus();
        }
    } else {
        rt.composer.blur();
        rt.timelinePickerView.update(rt.timelinePicker);
        if (rt.pendingUiRequest === undefined) {
            rt.timelinePickerView.focus();
        }
    }
    renderState(rt);
}

export function withSessionSwitchDeadline<T>(rt: TuiRuntime, 
    request: Promise<T>,
    discardLate: (value: T) => void,
    timeoutMessage = "timed out",
): Promise<T> {
    let timedOut = false;
    let timeout: ReturnType<typeof setTimeout>;
    const deadline = new Promise<never>((_resolve, reject) => {
        timeout = setTimeout(() => {
            timedOut = true;
            reject(new Error(timeoutMessage));
        }, rt.dependencies.sessionSwitchTimeoutMs ?? SESSION_SWITCH_TIMEOUT_MS);
        timeout.unref?.();
    });
    void request.then((value) => {
        if (timedOut) {
            discardLate(value);
        }
    }, () => undefined);
    return Promise.race([request, deadline]).finally(() => {
        clearTimeout(timeout);
    });
}

export function recordSessionSwitchOutcome(rt: TuiRuntime, 
    outcome: "completed" | "failed",
    error?: unknown,
): void {
    if (rt.sessionSwitchStartedAt === undefined) return;
    rt.flightRecorder?.record({
        type: `session_switch_${outcome}`,
        operation: rt.sessionSwitchOperation ?? "unknown",
        durationMs: Math.round(performance.now() - rt.sessionSwitchStartedAt),
        ...(error === undefined
            ? {}
            : { error: error instanceof Error ? error.message : String(error) }),
    });
    rt.sessionSwitchStartedAt = undefined;
    rt.sessionSwitchOperation = undefined;
    rt.sessionSwitchBufferedUpdates = [];
    rt.sessionSwitchClearingMain = false;
}

export function discardSwitchTarget(rt: TuiRuntime, next: TuiAgentClient): void {
    void next.detach().catch(() => next.close());
}

export async function leaveSwitchSource(rt: TuiRuntime, 
    source: TuiAgentClient,
    disposition: TuiSessionLeaveDisposition,
    companions: readonly TuiAgentClient[] = [],
    allowRecallSwitch = false,
): Promise<TuiSessionLeaveResult> {
    if (!allowRecallSwitch && blockQueueRecallDeparture(rt, [...companions, source])) {
        throw new Error("Wait for the queued prompt to return before switching conversations");
    }
    const seen = new Set<TuiAgentClient>();
    let sourceResult: TuiSessionLeaveResult | undefined;
    for (const candidate of [...companions, source]) {
        if (seen.has(candidate)) continue;
        seen.add(candidate);
        if (allowRecallSwitch && hasLiveQueueRecall(rt, candidate)) {
            if (candidate === source) sourceResult = { sourceOutcome: "retained", remainingInteractiveClients: 1 };
            continue;
        }
        if (isWorkerFreeClient(candidate)) {
            const result = {
                sourceOutcome: "detached" as const,
                remainingInteractiveClients: 0,
            };
            if (candidate === source) sourceResult = result;
            continue;
        }
        const candidateId = candidate.agentId;
        if (candidateId === undefined) {
            throw new Error(
                "stopping the current conversation is unavailable",
            );
        }
        let result: TuiSessionLeaveResult;
        if (
            candidate.release !== undefined
            && candidate.supportsHostCapability?.(
                HOST_CAPABILITY_AGENT_ATTACHMENT_RELEASE,
            ) === true
        ) {
            const released = await withSessionSwitchDeadline(
                rt,
                candidate.release(
                    disposition === "keep_running"
                        ? "keep_running"
                        : "stop_if_last",
                ),
                () => undefined,
                closeSessionFailure("failed"),
            );
            result = {
                sourceOutcome: released.outcome,
                remainingInteractiveClients:
                    released.remainingInteractiveClients,
            };
        } else {
            if (disposition === "keep_running") {
                result = {
                    sourceOutcome: "detached",
                    remainingInteractiveClients: 0,
                };
                if (candidate === source) sourceResult = result;
                continue;
            }
            if (rt.dependencies.closeSession === undefined) {
                throw new Error(
                    "stopping the current conversation is unavailable",
                );
            }
            const closed = await withSessionSwitchDeadline(
                rt,
                rt.dependencies.closeSession(candidateId),
                () => undefined,
                closeSessionFailure("failed"),
            );
            if (closed.status !== "closed") {
                throw new Error(closeSessionFailure(closed.reason));
            }
            result = {
                sourceOutcome: "stopped",
                remainingInteractiveClients: 0,
            };
        }
        if (candidate === source) sourceResult = result;
    }
    return sourceResult ?? {
        sourceOutcome: "detached",
        remainingInteractiveClients: 0,
    };
}

// Quitting must not wait forever on a host that never answers the release.
export const CLIENT_SHUTDOWN_TIMEOUT_MS = 3_000;

// A manual reconnect that finds the host busy waits rather than failing; the
// host refuses only while another turn is running.
const HOST_BUSY_RECONNECT_MS = 3_000;
const HOST_BUSY_RECONNECT_ATTEMPTS = 100;

// The detach chord exits through this path too: it keeps the conversation instead.
function shutdownReleasePolicy(rt: TuiRuntime): AttachmentReleasePolicy {
    return rt.keepRunningOnExit === true ? "keep_running" : "stop_if_last";
}

export async function stopClientForShutdown(rt: TuiRuntime, source: TuiAgentClient): Promise<void> {
    let timeout: ReturnType<typeof setTimeout> | undefined;
    const deadline = new Promise<"timed_out">((resolve) => {
        timeout = setTimeout(
            () => resolve("timed_out"),
            rt.dependencies.shutdownTimeoutMs ?? CLIENT_SHUTDOWN_TIMEOUT_MS,
        );
    });
    const stopped = stopClientGracefully(rt, source, shutdownReleasePolicy(rt)).then(
        () => "stopped" as const,
        () => "stopped" as const,
    );
    const outcome = await Promise.race([stopped, deadline]);
    clearTimeout(timeout);
    if (outcome === "timed_out") {
        rt.flightRecorder?.record({
            type: "client_shutdown_timed_out",
            agentId: source.agentId ?? "unknown",
        });
        source.close();
    }
}

async function stopClientGracefully(
    rt: TuiRuntime,
    source: TuiAgentClient,
    policy: AttachmentReleasePolicy,
): Promise<void> {
    if (isWorkerFreeClient(source)) {
        await source.detach().catch(() => source.close());
        return;
    }
    const sourceId = source.agentId;
    if (
        source.release !== undefined
        && source.supportsHostCapability?.(
            HOST_CAPABILITY_AGENT_ATTACHMENT_RELEASE,
        ) === true
    ) {
        await source.release(policy).catch(() => undefined);
    } else if (
        policy === "stop_if_last"
        && sourceId !== undefined
        && rt.dependencies.closeSession !== undefined
    ) {
        await rt.dependencies.closeSession(sourceId).catch(() => undefined);
    }
    await source.detach().catch(() => source.close());
}

export async function discardCreatedSwitchTarget(rt: TuiRuntime, 
    next: TuiAgentClient,
): Promise<void> {
    const targetId = next.agentId;
    if (targetId === undefined || rt.dependencies.closeSession === undefined) {
        discardSwitchTarget(rt, next);
        return;
    }
    await rt.dependencies.closeSession(targetId).catch(() => undefined);
    await next.detach().catch(() => next.close());
}

export function beginFork(rt: TuiRuntime, boundaryId: string): void {
    if (blockQueueRecallDeparture(rt)) return;
    rt.timelinePicker = undefined;
    rt.timelinePickerView.box.visible = false;
    if (rt.dependencies.forkSession === undefined) {
        rt.state = appendTuiError(rt.state, "Forking this session is unavailable");
        rt.composer.focus();
        renderState(rt);
        return;
    }
    const sourceAgentId = rt.client.agentId;
    if (sourceAgentId === undefined) {
        rt.state = appendTuiError(rt.state, "Current session ID is unavailable");
        rt.composer.focus();
        renderState(rt);
        return;
    }
    rt.sessionSwitchPending = true;
    rt.sessionSwitchActivity = "forking session…";
    renderState(rt);
    void withSessionSwitchDeadline(rt, 
        rt.dependencies.forkSession(sourceAgentId, boundaryId),
        (result) => discardSwitchTarget(rt, result.client),
    ).then((result) => {
        if (rt.shuttingDown) {
            void result.client.detach().catch(() => result.client.close());
            return;
        }
        switchToClient(rt, result.client, {
            text: result.prompt.content
                .filter((part) => part.type === "text")
                .map((part) => part.text)
                .join(""),
            attachmentIds: result.prompt.content.flatMap((part) =>
                part.type === "image_attachment"
                    ? [part.attachmentId]
                    : []
            ),
        });
    }).catch((error) => {
        if (rt.shuttingDown) return;
        rt.sessionSwitchPending = false;
        const message = error instanceof Error ? error.message : String(error);
        rt.state = appendTuiError(
            rt.state,
            `Could not fork this session: ${message}`,
        );
        rt.composer.focus();
        renderState(rt);
    });
}

export function beginHostReconnect(rt: TuiRuntime, 
    options: {
        readonly clearComposer: boolean;
        readonly manual?: boolean;
        readonly lossMessage?: string;
        /** Wraps the failure text in the conversation. Default: "Could not reconnect: <message>". */
        readonly failureText?: (message: string) => string;
    },
): void {
    if (!rt.connectionFailed && options.lossMessage === undefined && blockQueueRecallDeparture(rt)) return;
    const currentAgentId = rt.client.agentId;
    const home = isHomeClient(rt.client);
    if (options.manual === true && currentAgentId !== undefined) {
        rt.hostReconnectBudget?.clear(currentAgentId);
    }
    if (
        rt.sessionSwitchPending
        || (home
            ? rt.dependencies.reconnectHome === undefined
            : rt.dependencies.reconnectSession === undefined || currentAgentId === undefined)
    ) {
        return;
    }
    const reconnectDraft = currentDraft(rt);
    if (rt.relaunching !== true) {
        const mismatch = installedBuildMismatch(rt.dependencies.clientBuildId, rt.dependencies.installedBuildId?.());
        if (mismatch !== undefined) {
            handleInstalledBuildChange(rt, currentAgentId, mismatch.clientBuildId, mismatch.installedBuildId, reconnectDraft, options.failureText);
            return;
        }
    }
    if (options.clearComposer) {
        rt.composer.clearComposer();
    }
    rt.hostReconnectProbeId = undefined;
    rt.hostReconnectProbe = undefined;
    rt.sessionSwitchPending = true;
    // Connected: restart a healthy host so host-side changes (e.g. an extension) take effect.
    // Disconnected: attach to whatever answers instead of asking it to shut down.
    // A host that automatic recovery just started must not be replaced by a manual reconnect.
    const replaceExisting = options.manual === true && !rt.connectionFailed && !rt.hostLost;
    rt.sessionSwitchActivity = replaceExisting ? "restarting host…" : "reconnecting…";
    const confirmWedge = options.manual === true;
    // The session process outlives a lost host, so its turn and questions are still live.
    const stayAttached = replaceExisting || rt.hostLost;
    if (!stayAttached) {
        settleLostHost(rt, "Host connection closed");
    }
    const draft = options.clearComposer ? undefined : reconnectDraft;
    const boot = createReconnectBoot(rt, rt.dependencies.sessionSwitchTimeoutMs ?? SESSION_SWITCH_TIMEOUT_MS);
    const reconnectOptions = {
        ...(replaceExisting ? { replaceExisting: true } : {}),
        ...(confirmWedge ? { confirmWedge: true } : {}),
        ...(rt.relaunching === true && rt.dependencies.relaunchTui !== undefined
            ? { attachOnly: true }
            : {}),
        boot: boot.boot,
    };
    const reconnect = Promise.resolve().then(() => home
        ? rt.dependencies.reconnectHome!(reconnectOptions).then(() =>
            createHomeClient(rt.client.workspace ?? process.cwd(), rt.homeClientOptions))
        : rt.dependencies.reconnectSession!(currentAgentId!, reconnectOptions));
    renderState(rt);
    void boot.waitFor(
        reconnect,
        ((next: TuiAgentClient) => discardSwitchTarget(rt, next)),
    ).then((next) => {
        if (rt.shuttingDown) {
            discardSwitchTarget(rt, next);
            return;
        }
        rt.hostBusyReconnectAttempts = 0;
        switchToClient(rt, next, draft, { preserveReconnectTranscript: !home });
        const reconnectNotice = boot.notice();
        if (reconnectNotice !== undefined) {
            showReconnectBootNotice(rt, reconnectNotice, !home);
        } else if (options.manual === true) {
            // A healthy restart reports nothing of its own; say it finished so
            // the person who asked for it is not left guessing.
            rt.state = appendTuiNotice(rt.state, "Host reconnected.", "soft");
            renderState(rt);
        }
        if (home) {
            requestSessionSettings(rt);
            void refreshHomeSessions(rt);
        }
        if (options.manual !== true) {
            rt.flightRecorder?.record({ type: "host_restart_outcome", outcome: "completed" });
        }
    }).catch((error) => {
        if (options.manual !== true) {
            rt.flightRecorder?.record({
                type: "host_restart_outcome",
                outcome: "failed",
                error: error instanceof Error ? error.message : String(error),
            });
        }
        if (rt.shuttingDown) return;
        rt.sessionSwitchPending = false;
        showReconnectBootNotice(rt, boot.notice(), false);
        if (error instanceof InstalledBuildChangedError) {
            handleInstalledBuildChange(rt, currentAgentId, error.clientBuildId, error.installedBuildId, reconnectDraft, options.failureText);
            return;
        }
        if (error instanceof HostReplacementBusyError) {
            if (home) {
                const attempts = (rt.hostBusyReconnectAttempts ?? 0) + 1;
                rt.hostBusyReconnectAttempts = attempts;
                if (attempts <= HOST_BUSY_RECONNECT_ATTEMPTS) {
                    if (attempts === 1) {
                        rt.state = appendTuiNotice(
                            rt.state,
                            "Waiting for the running turn to finish before reconnecting.",
                            "soft",
                        );
                        renderState(rt);
                    }
                    setTimeout(() => {
                        if (!rt.shuttingDown) beginHostReconnect(rt, options);
                    }, HOST_BUSY_RECONNECT_MS).unref?.();
                    return;
                }
                rt.hostBusyReconnectAttempts = 0;
                rt.openInspectDocument({
                    title: "Reconnect host",
                    markdown: "Could not restart the host: other work is still using it. Choose Reconnect host again once that work finishes.",
                });
                return;
            }
            if (options.lossMessage !== undefined) {
                rt.connectionFailed = true;
                rt.connectionFailure = options.lossMessage;
                rt.hostBuildRefusal = undefined;
                rt.activity = "disconnected";
                settleLostHost(rt, options.lossMessage);
                rt.state = appendLostHostEntry(rt.state, options.lossMessage, rt.plannedHostStop);
            }
            rt.state = appendTuiError(rt.state, reconnectBusyMessage());
            rt.composer.focus();
            renderState(rt);
            return;
        }
        if (error instanceof HostBuildChangedError) {
            refuseChangedHostBuild(rt, error, options.failureText);
            return;
        }
        const message = error instanceof Error ? error.message : String(error);
        // An empty conversation is not stored on the host, so a restart loses
        // it. Nothing was lost on screen, so open a fresh one instead of
        // reporting a failure the person cannot act on.
        if (home
            && /no session with this id/i.test(message)
            && rt.dependencies.createSession !== undefined) {
            void rt.dependencies.createSession(rt.client.workspace ?? process.cwd()).then(
                (next) => {
                    if (rt.shuttingDown) return;
                    switchToClient(rt, next, reconnectDraft, {
                        preserveReconnectTranscript: false,
                    });
                    rt.state = appendTuiNotice(
                        rt.state,
                        "Reconnected with a new conversation.",
                        "soft",
                    );
                    renderState(rt);
                },
                () => {
                    rt.openInspectDocument({
                        title: "Reconnect host",
                        markdown: `Could not reconnect: ${message}`,
                    });
                },
            );
            return;
        }
        if (home) {
            rt.openInspectDocument({ title: "Reconnect host", markdown: `Could not reconnect: ${message}` });
            return;
        }
        if (options.lossMessage !== undefined && !rt.connectionFailed) {
            rt.connectionFailed = true;
            rt.connectionFailure = options.lossMessage;
            rt.hostBuildRefusal = undefined;
            rt.activity = "disconnected";
            settleLostHost(rt, options.lossMessage);
            rt.state = appendLostHostEntry(rt.state, options.lossMessage, rt.plannedHostStop);
            rt.state = appendTuiError(rt.state, `Could not reconnect: ${message}`);
            rt.composer.focus();
            renderState(rt);
            return;
        }
        if (rt.connectionFailed) {
            rt.state = appendTuiError(
                rt.state,
                options.failureText === undefined
                    ? `Could not reconnect: ${message}`
                    : options.failureText(message),
            );
            renderState(rt);
            return;
        }
        if (stayAttached) {
            rt.connectionFailed = true;
            rt.connectionFailure = message;
            rt.hostBuildRefusal = undefined;
            rt.activity = "disconnected";
            settleLostHost(rt, message);
            rt.state = appendTuiError(
                rt.state,
                `Could not reconnect: ${message}`,
            );
            rt.composer.focus();
            renderState(rt);
            return;
        }
        reportConnectionError(rt, error, true);
    });
}

export function showReconnectBootNotice(rt: TuiRuntime, notice: string | undefined, waitForHistory: boolean): void {
    if (notice === undefined) return;
    rt.state = appendTuiNotice(rt.state, notice);
    if (waitForHistory) rt.pendingReconnectNotice = notice;
    if (isHomeClient(rt.client)) rt.homeCommandMode = true;
    renderState(rt);
    focusActiveSurface(rt);
}

function handleInstalledBuildChange(
    rt: TuiRuntime,
    sessionId: string | undefined,
    clientBuildId: string,
    installedBuildId: string,
    draft: ReturnType<typeof currentDraft>,
    failureText?: (message: string) => string,
): void {
    const relaunch = rt.dependencies.relaunchTui;
    if (relaunch === undefined) {
        refuseInstalledBuildChange(rt, clientBuildId, installedBuildId, failureText);
        return;
    }
    void relaunch({ ...(sessionId === undefined ? {} : { sessionId }), ...(draft === undefined ? {} : { draft }) })
        .catch((error: unknown) => {
            if (rt.shuttingDown) return;
            const message = error instanceof Error ? error.message : String(error);
            const text = failureText?.(message) ?? `Could not reconnect: ${message}`;
            if (isHomeClient(rt.client)) {
                rt.openInspectDocument({ title: "Reconnect host", markdown: text });
                return;
            }
            rt.state = appendTuiError(rt.state, text);
            renderState(rt);
            rt.composer.focus();
        });
}

export function refuseInstalledBuildChange(
    rt: TuiRuntime,
    clientBuildId: string,
    installedBuildId: string,
    failureText?: (message: string) => string,
): void {
    rt.sessionSwitchPending = true;
    void (async () => {
        await withSessionSwitchDeadline(rt, rt.dependencies.refuseOtherHostBuild?.() ?? Promise.resolve(), () => {});
        if (rt.shuttingDown) return;
        rt.sessionSwitchPending = false;
        const message = installedBuildChangedMessage("TUI", { clientBuildId, installedBuildId });
        rt.connectionFailed = true;
        rt.connectionFailure = "installed Vera is a different build";
        rt.hostBuildRefusal = { hostBuildId: undefined };
        rt.activity = "disconnected";
        settleLostHost(rt, message);
        if (isHomeClient(rt.client)) {
            rt.openInspectDocument({ title: "Reconnect host", markdown: message });
            return;
        }
        rt.state = appendTuiError(rt.state, message);
        renderState(rt);
        rt.composer.focus();
    })().catch((error: unknown) => {
        if (rt.shuttingDown) return;
        rt.sessionSwitchPending = false;
        if (error instanceof HostBuildChangedError) {
            refuseChangedHostBuild(rt, error, failureText);
            return;
        }
        const message = error instanceof Error ? error.message : String(error);
        const text = failureText?.(message) ?? `Could not reconnect: ${message}`;
        if (isHomeClient(rt.client)) {
            rt.openInspectDocument({ title: "Reconnect host", markdown: text });
            return;
        }
        rt.state = appendTuiError(rt.state, text);
        renderState(rt);
        rt.composer.focus();
    });
}

export function settleLostHost(rt: TuiRuntime, reason: string): void {
    rt.hostLost = false;
    for (const pending of rt.pendingOneshots.values()) {
        pending.reject(new Error(reason));
    }
    rt.pendingOneshots.clear();
    const mainDraft = mainComposerContext(rt);
    for (const image of mainDraft.pendingImages) {
        releaseDroppedImage(rt, image.requestId);
        mainDraft.composer.removeImageChip(image.requestId);
    }
    mainDraft.pendingImages = [];
    // A withdrawal in flight may already have removed its prompt; only a later result may restore it.
    markPendingQueueRecallsUnknown(rt);
    mainDraft.submitAfterImageAttachment = false;
    const interruptedRename = rt.pendingSessionRename;
    rt.pendingSessionRename = undefined;
    const interruptedSidebarRename = rt.pendingSidebarSessionRename;
    rt.pendingSidebarSessionRename = undefined;
    const interruptedRenames = [interruptedRename, interruptedSidebarRename];
    forEachSideComposerContext(rt, (draft) => {
        interruptedRenames.push(draft.pendingRename);
        draft.pendingRename = undefined;
    });
    for (const pending of interruptedRenames) {
        if (pending?.commandText !== undefined && pending.origin !== undefined
            && pending.clearedRevision !== undefined) {
            restorePromptOrigin(rt, pending.origin, pending.clearedRevision, pending.commandText);
        }
    }
    rt.pendingUiRequest = undefined;
    rt.queuedUiRequests.length = 0;
    rt.activeConfigurationRequest = undefined;
    rt.queuedConfigurationRequests.length = 0;
    rt.timelinePicker = undefined;
    rt.settingsPicker = undefined;
    rt.standingNudges = undefined;
    rt.extensionsList = undefined;
    rt.namePrompt = undefined;
    rt.providerForm = undefined;
    rt.requestOptionsEditor = undefined;
    rt.commandPalette = undefined;
    rt.modelSwitcher = undefined;
    rt.help = undefined;
    rt.confirmingFullAccess = false;
    rt.admissionDialog = undefined;
    rt.admissionReturnPicker = undefined;
    rt.sessionTrashCandidate = undefined;
    rt.sessionTrashPending = false;
    rt.sessionCloseConfirm = undefined;
    rt.abortRequested = false;
    rt.workingSince = undefined;
    rt.phaseSince = undefined;
    rt.quietSince = undefined;
    rt.state = failTuiConnection(rt.state);
}

export function reportConnectionError(rt: TuiRuntime, error: unknown, receiveEnded = false): void {
    if (rt.shuttingDown || rt.connectionFailed || rt.sessionSwitchPending) {
        return;
    }
    if (!receiveEnded && rt.client.onStopWait !== undefined && isTransportClosure(error)) {
        // A send failure can run before a stop frame already buffered by the socket.
        const client = rt.client;
        const generation = rt.clientGeneration;
        setTimeout(() => {
            if (rt.client === client && rt.clientGeneration === generation) {
                reportConnectionError(rt, error, true);
            }
        }, 0);
        return;
    }
    if (error instanceof HostBuildChangedError) {
        refuseChangedHostBuild(rt, error);
        return;
    }
    const message = error instanceof HostConnectionClosedError
        || (error instanceof Error && ["ECONNRESET", "EPIPE", "ENOTCONN"].includes(
            (error as NodeJS.ErrnoException).code ?? "",
        ))
        || (error instanceof Error && error.message === "Agent attachment is closed")
        ? "Lost the connection to the host."
        : error instanceof Error ? error.message : String(error);
    if (isHomeClient(rt.client)) {
        rt.state = appendTuiError(rt.state, message);
        renderState(rt);
        return;
    }
    rt.flightRecorder?.record({ type: "host_connection_lost", reason: message });
    if (
        rt.plannedHostStop === true
        && rt.relaunching !== true
        && rt.renderer.controlState !== RendererControlState.EXPLICIT_SUSPENDED
        && rt.renderer.controlState !== RendererControlState.EXPLICIT_STOPPED
    ) {
        restoreRawInput(rt.renderer.stdin);
    }
    if (
        rt.client.viewOnly === true
        || rt.client.failed === true
        || rt.agentFailedThisAttachment
    ) {
        rt.connectionFailed = true;
        rt.connectionFailure = message;
        rt.hostBuildRefusal = undefined;
        rt.activity = "disconnected";
        settleLostHost(rt, message);
        rt.state = appendLostHostEntry(rt.state, message, rt.plannedHostStop);
        renderState(rt);
        rt.composer.focus();
        return;
    }
    if (
        automaticReconnectAllowed(rt.plannedHostStop, rt.relaunching)
        && rt.dependencies.reconnectSession !== undefined
        && rt.client.agentId !== undefined
        && (rt.hostReconnectBudget ??= new ReconnectBudget()).tryStart(rt.client.agentId)
    ) {
        rt.hostReconnectAttempted = true;
        beginHostReconnect(rt, { clearComposer: false, lossMessage: message });
        return;
    }
    rt.connectionFailed = true;
    rt.activity = "disconnected";
    rt.connectionFailure = message;
    rt.hostBuildRefusal = undefined;
    settleLostHost(rt, message);
    rt.state = appendLostHostEntry(rt.state, message, rt.plannedHostStop);
    renderState(rt);
    rt.composer.focus();
}

function isTransportClosure(error: unknown): boolean {
    return error instanceof HostConnectionClosedError
        || (error instanceof Error && (
            ["ECONNRESET", "EPIPE", "ENOTCONN"].includes((error as NodeJS.ErrnoException).code ?? "")
            || error.message === "Agent attachment is closed"
            || error.message === "host connection closed"
        ));
}

// A planned stop without a relaunch in progress waits for the user's restart key.
export function automaticReconnectAllowed(
    plannedHostStop: boolean | undefined,
    relaunching: boolean | undefined,
): boolean {
    return !(plannedHostStop === true && relaunching !== true);
}

// The footer drops the reason once this runs, so it is not shown twice.
function disconnectedConversationMessage(reason: string): string {
    const sentence = /[.!?]$/.test(reason) ? reason : `${reason}.`;
    return `${sentence} ${disconnectedRecoveryHint()}`;
}

// A planned stop is a notice, not an error: the host closed on purpose after its wait cleared.
export function appendLostHostEntry(
    state: TuiState,
    reason: string,
    plannedHostStop: boolean | undefined,
): TuiState {
    if (plannedHostStop === true) {
        return appendTuiDiagnostic(state, "host_stopped", `The host stopped. ${disconnectedRecoveryHint()}`);
    }
    return appendTuiError(state, disconnectedConversationMessage(reason));
}

// No automatic restart: discovery would hop to another client in this terminal or replace the host.
function refuseChangedHostBuild(
    rt: TuiRuntime,
    error: HostBuildChangedError,
    failureText?: (message: string) => string,
): void {
    rt.flightRecorder?.record({
        type: "host_build_changed",
        clientBuildId: error.clientBuildId,
        ...(error.hostBuildId === undefined ? {} : { hostBuildId: error.hostBuildId }),
    });
    rt.connectionFailed = true;
    rt.connectionFailure = "host is a different build";
    rt.hostBuildRefusal = { hostBuildId: error.hostBuildId };
    rt.activity = "disconnected";
    settleLostHost(rt, error.message);
    const message = hostBuildChangedMessage(error);
    if (isHomeClient(rt.client)) {
        rt.openInspectDocument({ title: "Reconnect host", markdown: message });
        return;
    }
    rt.state = appendTuiError(rt.state, failureText === undefined ? message : failureText(message));
    renderState(rt);
    rt.composer.focus();
}

export function hostBuildChangedMessage(error: HostBuildChangedError): string {
    const host = error.hostBuildId === undefined
        ? "a build that did not report its ID"
        : `build ${error.hostBuildId}`;
    return `The Vera host is now ${host}, and this TUI is build ${error.clientBuildId}. `
        + "Quit and reopen Vera to continue.";
}
