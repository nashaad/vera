import { modelSelectionCleared } from "../../../src/host/model-catalog-settings.ts";
import { isHomeClient } from "../home-client.ts";
import { isApprovalMode } from "../../../src/engine/permissions.ts";
import type { SessionModelSettingsHistoryUpdate, UiRequestUpdate } from "../../../src/engine/protocol.ts";
import { HOST_CAPABILITY_PROMPT_QUEUE_RELEASE, HOST_CAPABILITY_SESSION_SCOPED_STATE } from "../../../src/host/capabilities.ts";
import type { IdentifiedTuiAgentClient, TuiAgentClient } from "../agent-client.ts";
import { visibleTuiAgentMentions } from "../agent-message-routing.ts";
import { isCurrentTuiExtensionComposeTarget, type TuiExtensionComposeTarget } from "../client-extension-compose.ts";
import { AUTO_MODE_ANIMATION_DURATION_MS } from "../dial-paint.ts";
import { dialAccessAllowed, openDialStrip } from "../dials.ts";
import { abortProviderHealthCheck, displayModeLabel, focusActiveSurface, notifyExtensionSettings, rememberOpenPaneGroup, renderState, reportConnectionError, requestAgentSettings, requestExtensionPicker, requestPermissionsChange, sendCommand, showModeToast, showStatusNotice, switchToClient } from "../main.ts";
import { clearSidebarEntryNodes } from "../main/chrome.ts";
import { mergeTuiModelPickerSettings } from "../settings-picker.ts";
import { appendTuiNotice, type TuiState } from "../state.ts";
import { closeStopWaitCard, isStopWaitCardUpdate, STOP_WAIT_WRAP_UP_CHOICE, STOP_WAIT_WRAP_UP_NOTES_LIMIT, stopNow, stopWaitCardChoice, stopWaitCardUpdate } from "../stop-wait.ts";
import type { UiResponseCommand } from "../../../src/engine/protocol.ts";
import type { TuiAgentCatalog, TuiAgentCatalogRow, TuiRuntime } from "./runtime.ts";
import { randomUUID } from "node:crypto";
import { loadModelPickerPreferences } from "../theme-preference.ts";
import { beginCreateSession, currentDraft } from "./session-ops.ts";
import { registerRightPaneChat } from "./right-pane.ts";
import { blockQueueRecallDeparture, flushDeferredQueueRecall } from "./queue-recall.ts";
import { activeComposerContext, clientForComposerContext } from "./composer-context.ts";

export async function openExtensionAgent(rt: TuiRuntime, 
    extensionId: string,
    next: IdentifiedTuiAgentClient,
    pane: "main" | "sidebar",
    replaceSidebarOwner = false,
    mention?: string,
    attachmentLifetime: "ephemeral" | "durable" = "durable",
    initialApprovalMode?: string,
    statusLabel?: string,
    signal?: AbortSignal,
): Promise<void> {
    signal?.throwIfAborted();
    if (pane === "main" && blockQueueRecallDeparture(rt)) {
        await next.detach().catch(() => next.close());
        return;
    }
    if (pane === "main") {
        switchToClient(rt, next, undefined, { preserveSidebar: true });
        return;
    }
    await rt.hostedSidebar.adopt({
        extensionId,
        client: next,
        replaceOwner: replaceSidebarOwner,
        mention,
        attachmentLifetime,
        initialApprovalMode,
        statusLabel,
        signal,
        activate(attached, previousModeLabel) {
            registerRightPaneChat(rt, attached.agentId, statusLabel ?? mention ?? attached.agentId);
            rememberOpenPaneGroup(rt);
            rt.sidebarSessionTitle = undefined;
            clearSidebarEntryNodes(rt);
            rt.sidebar.clear();
            rt.sidebar.setHeader(undefined);
            rt.sidebarHeaderVisible = true;
            rt.sidebar.open();
            setSidebarFocused(rt, true);
            rt.composer.focus();
            rt.hostedSidebar.start();
            requestAgentSettings(rt, attached.client);
            renderState(rt);
            if (
                previousModeLabel !== undefined
                && statusLabel !== undefined
                && previousModeLabel !== statusLabel
            ) {
                showModeToast(rt, 
                    `Switched from ${displayModeLabel(previousModeLabel)} to ${displayModeLabel(statusLabel)} mode`,
                );
            }
        },
    });
}

export function focusedAgentClient(rt: TuiRuntime): TuiAgentClient {
    const mapped = clientForComposerContext(rt, activeComposerContext(rt));
    if (mapped !== undefined) return mapped;
    return rt.sidebar.isFocused() && rt.hostedSidebar.pane !== undefined
        ? rt.hostedSidebar.pane.client
        : rt.client;
}

export function isCurrentExtensionComposeTarget(rt: TuiRuntime, 
    target: TuiExtensionComposeTarget,
): boolean {
    return isCurrentTuiExtensionComposeTarget(target, {
        client: focusedAgentClient(rt),
        clientGeneration: rt.clientGeneration,
        surfaceGeneration: rt.composeSurfaceGeneration,
        sessionSwitchPending: rt.sessionSwitchPending,
    });
}

export function focusedAgentState(rt: TuiRuntime): TuiState {
    const mapped = clientForComposerContext(rt, activeComposerContext(rt));
    if (mapped !== undefined && mapped === rt.client) return rt.state;
    if (mapped !== undefined) {
        return rt.hostedSidebar.attachments.find((item) => item.pane.client === mapped)?.pane.state.state ?? rt.state;
    }
    return rt.sidebar.isFocused() && rt.hostedSidebar.pane !== undefined
        ? rt.hostedSidebar.pane.state.state
        : rt.state;
}

export function modelSettingsForAgent(rt: TuiRuntime, 
    target: TuiAgentClient | undefined,
): TuiState["modelSettings"] {
    if (target === undefined || target === rt.client) {
        return rt.state.modelSettings;
    }
    return rt.hostedSidebar.pane?.client === target
        ? rt.hostedSidebar.pane.state.state.modelSettings
        : undefined;
}

export function modelSettingsForOpenPicker(rt: TuiRuntime, 
    poolSource?: TuiState["modelSettings"],
): TuiState["modelSettings"] {
    const target = modelSettingsForAgent(rt, rt.settingsPickerAgent);
    return mergeTuiModelPickerSettings(target, poolSource);
}

export interface PooledModelEntry {
    readonly provider?: string;
    readonly model: string;
    readonly poolName?: string;
    readonly levels: readonly string[];
    readonly defaultLevel?: string;
    readonly available?: boolean;
}

export function dialPool(rt: TuiRuntime): readonly PooledModelEntry[] {
    return (focusedAgentState(rt).modelSettings?.pooled ?? []).map(
        (entry) => ({
            provider: entry.provider,
            model: entry.model,
            poolName: entry.displayName ?? entry.poolName ?? entry.label,
            levels: entry.levels.map((level) => level.id),
            ...(entry.defaultLevel === undefined
                ? {}
                : { defaultLevel: entry.defaultLevel }),
            available: entry.available,
        }),
    );
}

export interface CommittedModelPair {
    readonly provider?: string;
    readonly model: string;
    readonly effort?: string;
}

export function committedDialPair(rt: TuiRuntime): CommittedModelPair | undefined {
    if (isHomeClient(focusedAgentClient(rt))) return undefined;
    const settings = focusedAgentState(rt).modelSettings;
    return settings === undefined || modelSelectionCleared(settings) ? undefined : {
        ...(settings.provider === undefined
            ? {}
            : { provider: settings.provider }),
        model: settings.model,
        ...(settings.reasoningEffort === undefined
            ? {}
            : { effort: settings.reasoningEffort }),
    };
}

export function openDials(rt: TuiRuntime): void {
    const target = focusedAgentClient(rt);
    if (
        target.supportsHostCapability?.(
            HOST_CAPABILITY_SESSION_SCOPED_STATE,
        ) === false
    ) {
        rt.state = appendTuiNotice(
            rt.state,
            "This host does not support session-scoped state, so the dial strip is unavailable.",
        );
        renderState(rt);
        return;
    }
    const catalog = rt.agentCatalog;
    rt.dialStrip = openDialStrip({
        agents: catalog?.agents.map((agent) => agent.name),
        currentAgent: catalog?.selected ?? focusedAgentState(rt).agent?.name,
        agentPostures: Object.fromEntries(
            catalog?.agents.flatMap((agent) =>
                agent.posture === undefined
                    ? []
                    : [[agent.name, agent.posture] as const]
            ) ?? [],
        ),
        agentForbiddenAccess: Object.fromEntries(
            catalog?.agents.flatMap((agent) =>
                agent.forbiddenAccess === undefined
                    ? []
                    : [[agent.name, agent.forbiddenAccess] as const]
            ) ?? [],
        ),
        permissionModes: ["readonly", "ask", "auto"],
        // Unknown until the session reports it; lighting a guess would hide the real mode.
        currentPermission: focusedAgentState(rt).approvalMode,
    });
    renderState(rt);
    focusActiveSurface(rt);
    if (catalog === undefined) {
        void requestAgentCatalog(rt, target).then((loaded) => {
            if (rt.dialStrip === undefined || loaded === undefined) return;
            const agents = loaded.agents.map((agent) => agent.name);
            rt.dialStrip = {
                ...rt.dialStrip,
                agents,
                agentIndex: Math.max(0, agents.indexOf(loaded.selected)),
                openedAgent: loaded.selected,
                agentPostures: Object.fromEntries(
                    loaded.agents.flatMap((agent) =>
                        agent.posture === undefined
                            ? []
                            : [[agent.name, agent.posture] as const]
                    ),
                ),
                agentForbiddenAccess: Object.fromEntries(
                    loaded.agents.flatMap((agent) =>
                        agent.forbiddenAccess === undefined
                            ? []
                            : [[agent.name, agent.forbiddenAccess] as const]
                    ),
                ),
            };
            renderState(rt);
        });
    }
}

export async function openAgentPicker(rt: TuiRuntime, selectedName?: string): Promise<void> {
    const target = focusedAgentClient(rt);
    let catalog = rt.agentCatalog;
    if (catalog === undefined) {
        catalog = await requestAgentCatalog(rt, target);
    }
    if (catalog === undefined) {
        rt.state = appendTuiNotice(
            rt.state,
            "This host does not support agents.",
        );
        renderState(rt);
        return;
    }
    if (
        selectedName !== undefined
        && !catalog.agents.some((agent) => agent.name === selectedName)
    ) {
        rt.state = appendTuiNotice(
            rt.state,
            `No agent named ${selectedName}; that settings destination is unavailable.`,
        );
        renderState(rt);
        return;
    }
    for (const notice of catalog.notices) {
        rt.state = appendTuiNotice(rt.state, notice, "soft");
    }
    while (true) {
        const current = rt.agentCatalog ?? catalog;
        const result = await requestExtensionPicker(rt, {
            title: "Agents",
            subtitle:
                "Switching agents re-reads the prefix, so the next turn is slower once.",
            rows: current.agents.map((agent) => ({
                id: agent.name,
                label: agentPickerLabel(agent),
                description: describeAgentRow(rt, agent),
                current: agent.name === current.selected,
            })),
            selectedId: selectedName ?? current.selected,
            actions: [
                { id: "select", label: "switch", keys: ["enter"] },
                {
                    id: "default",
                    label: "save session pair as default",
                    keys: ["d"],
                },
            ],
        }, new AbortController().signal);
        selectedName = undefined;
        if (result.outcome === "cancelled") return;
        const agent = current.agents.find(
            (candidate) => candidate.name === result.rowId,
        );
        if (agent === undefined) return;
        if (result.actionId === "select") {
            selectAgent(rt, agent.name);
            return;
        }
        if (!agent.writable) {
            rt.state = appendTuiNotice(
                rt.state,
                agentNotWritableNotice(agent),
            );
            renderState(rt);
            continue;
        }
        const pair = committedDialPair(rt);
        const named = pair === undefined ? undefined : dialPool(rt).find(
            (entry) =>
                entry.model === pair.model
                && (pair.provider === undefined
                    || entry.provider === pair.provider),
        )?.poolName;
        if (named === undefined) {
            rt.state = appendTuiNotice(
                rt.state,
                "Name this model in /model before saving it as an agent default.",
            );
            renderState(rt);
            continue;
        }
        void target.send({
            type: "update_agent_default_pair",
            requestId: randomUUID(),
            name: agent.name,
            pair: {
                name: named,
                ...(pair?.effort === undefined ? {} : { effort: pair.effort }),
            },
        }).catch(() => undefined);
        rt.state = appendTuiNotice(
            rt.state,
            `${agent.name}: default pair is now ${named}${
                pair?.effort === undefined ? "" : `·${pair.effort}`
            }.`,
            "soft",
        );
        renderState(rt);
    }
}

export function agentNotWritableNotice(agent: TuiAgentCatalogRow): string {
    if (agent.scope === "system") return `${agent.name} is built in, so its file cannot be written.`;
    if (agent.scope === "plugin") return `${agent.name} is provided by a plugin, so its file cannot be written.`;
    return `${agent.name} is registered by an extension, so its file cannot be written.`;
}

export function agentPickerLabel(agent: TuiAgentCatalogRow): string {
    if (agent.scope === "plugin") {
        return agent.plugin === undefined
            ? `${agent.name} (plugin)`
            : `${agent.name} (plugin ${agent.plugin})`;
    }
    return agent.scope === "extension" && agent.name !== "default"
        ? `${agent.name} (ext)`
        : agent.name;
}

export function describeAgentRow(rt: TuiRuntime, agent: TuiAgentCatalogRow): string {
    return [
        agent.tools === undefined
            ? "all tools"
            : `${agent.tools.length} tool${
                agent.tools.length === 1 ? "" : "s"
            }`,
        agent.skills === undefined
            ? "all skills"
            : `${agent.skills.length} skill${
                agent.skills.length === 1 ? "" : "s"
            }`,
        `posture: ${agent.posture ?? "host default"}`,
        ...(agent.defaultPair === undefined ? [] : [
            `default ${agent.defaultPair.name}${
                agent.defaultPair.effort === undefined
                    ? ""
                    : `·${agent.defaultPair.effort}`
            }`,
        ]),
    ].join(" · ");
}

export function selectAgent(rt: TuiRuntime, name: string): void {
    void focusedAgentClient(rt).send({
        type: "select_agent",
        requestId: randomUUID(),
        name,
    }).catch((error) => {
        rt.state = appendTuiNotice(
            rt.state,
            error instanceof Error ? error.message : String(error),
        );
        renderState(rt);
    });
    if (focusedAgentState(rt).working) {
        rt.state = appendTuiNotice(
            rt.state,
            `${name}: queued; applies after the current work.`,
            "soft",
        );
        renderState(rt);
    }
}

export function requestAgentCatalog(rt: TuiRuntime, 
    target: TuiAgentClient,
): Promise<TuiAgentCatalog | undefined> {
    const requestId = randomUUID();
    return new Promise((resolve) => {
        rt.pendingAgentCatalogs.set(requestId, resolve);
        void target.send({ type: "list_agents", requestId }).catch(() => {
            rt.pendingAgentCatalogs.delete(requestId);
            resolve(undefined);
        });
        // A host that answers nothing must not leave /agent hanging.
        setTimeout(() => {
            if (rt.pendingAgentCatalogs.delete(requestId)) resolve(undefined);
        }, 5_000);
    });
}

export function stopAutoModeAnimation(rt: TuiRuntime): void {
    if (rt.autoModeAnimationTimer !== undefined) {
        clearInterval(rt.autoModeAnimationTimer);
        rt.autoModeAnimationTimer = undefined;
    }
    rt.autoModeAnimationStartedAt = undefined;
}

export function startAutoModeAnimation(rt: TuiRuntime): void {
    stopAutoModeAnimation(rt);
    rt.autoModeAnimationStartedAt = Date.now();
    rt.autoModeAnimationTimer = setInterval(() => {
        if (
            rt.shuttingDown
            || rt.dialStrip === undefined
            || rt.autoModeAnimationStartedAt === undefined
        ) {
            stopAutoModeAnimation(rt);
            return;
        }
        if (
            Date.now() - rt.autoModeAnimationStartedAt
            >= AUTO_MODE_ANIMATION_DURATION_MS
        ) {
            stopAutoModeAnimation(rt);
        }
        renderState(rt);
    }, 16);
}

export function closeDials(rt: TuiRuntime): void {
    stopAutoModeAnimation(rt);
    rt.dialStrip = undefined;
    renderState(rt);
    focusActiveSurface(rt);
}

export function closeTransientOverlaysForUiRequest(rt: TuiRuntime): void {
    stopAutoModeAnimation(rt);
    rt.dialStrip = undefined;
    rt.settingsPicker = undefined;
    rt.standingNudges = undefined;
    rt.extensionsList = undefined;
    rt.commandPalette = undefined;
    rt.modelSwitcher = undefined;
    rt.help = undefined;
    rt.workTab = undefined;
    if (rt.workspaceRail === undefined) {
        rt.workspaceSidebar = undefined;
    }
    rt.searchOverlay = undefined;
    rt.queuedSearch = undefined;
    rt.workTabView.surface.visible = false;
    if (rt.workspaceRail === undefined) {
        rt.workspaceSidebarView.surface.visible = false;
    }
    rt.searchOverlayView.surface.visible = false;
    rt.doctorDialog = undefined;
    abortProviderHealthCheck(rt);
    rt.diagnosticsDialog = undefined;
    rt.extensionsDialog = undefined;
    rt.documentDialog = undefined;
    rt.animationsPreviewOpen = false;
    rt.jumpMenu = undefined;
    rt.jumpMenuBox.visible = false;
}

export function commitDials(rt: TuiRuntime, 
    agent: string | undefined,
    permission: string | undefined,
): void {
    const target = focusedAgentClient(rt);
    const opened = rt.dialStrip;
    if (opened !== undefined && permission !== undefined && !dialAccessAllowed(opened, permission, agent)) {
        rt.state = appendTuiNotice(rt.state, "That access mode is unavailable.");
        renderState(rt);
        return;
    }
    closeDials(rt);
    if (isHomeClient(target)) {
        if (isApprovalMode(permission)) rt.state = { ...rt.state, approvalMode: permission };
        renderState(rt);
        return;
    }
    const apply = () => {
        const client = target;
        if (agent !== undefined && agent !== opened?.openedAgent) {
            selectAgent(rt, agent);
        }
        if (permission !== undefined
            && permission !== opened?.openedPermission) {
            requestPermissionsChange(rt, permission, client, "session");
        }
    };
    apply();
}

export function setSidebarFocused(rt: TuiRuntime, focused: boolean): void {
    const tab = rt.rightPane.selected;
    if (tab !== undefined && (tab.kind !== "chat" || rt.hostedSidebar.pane?.agentId !== tab.agentId)) focused = false;
    if (rt.sidebar.isFocused() !== focused) {
        rt.composeSurfaceGeneration += 1;
    }
    rt.sidebar.setFocused(focused);
    flushDeferredQueueRecall(rt, focusedAgentClient(rt));
    rt.flightRecorder?.record({
        type: "focus_changed",
        surface: focused ? "sidebar_composer" : "main_composer",
    });
    const settings = focusedAgentState(rt).modelSettings;
    if (settings !== undefined) notifyExtensionSettings(rt, settings);
}

export function focusedUiRequest(rt: TuiRuntime): UiRequestUpdate | undefined {
    if (rt.reconnectBootQuestion !== undefined) return rt.reconnectBootQuestion.update;
    return rt.sidebar.isFocused() && rt.hostedSidebar.pane !== undefined
        ? rt.hostedSidebar.pane.state.pendingUiRequest
        : rt.pendingUiRequest;
}

export function focusedAbortRequested(rt: TuiRuntime): boolean {
    return rt.sidebar.isFocused() && rt.hostedSidebar.pane !== undefined
        ? rt.hostedSidebar.pane.state.abortRequested
        : rt.abortRequested;
}

export function focusedAgentCanAbort(rt: TuiRuntime): boolean {
    const focused = focusedAgentState(rt);
    return focused.working || focused.compactingSince !== undefined;
}

// Answers the local stop-wait card without treating the wrap-up request as a cut.
export function answerStopWaitCard(
    rt: TuiRuntime,
    response: UiResponseCommand | undefined,
): void {
    const wrapUpSelected = response?.response.type === "user_question"
        && response.response.outcome === "selected"
        && response.response.choiceId === STOP_WAIT_WRAP_UP_CHOICE;
    if (!wrapUpSelected && rt.stopWaitCard !== undefined) {
        rt.stopWaitCard = closeStopWaitCard(rt.stopWaitCard);
    }
    if (response !== undefined && stopWaitCardChoice(response) === "stop") {
        void stopWaitNow(rt).catch(((error: unknown) => reportConnectionError(rt, error)));
    } else if (
        wrapUpSelected
    ) {
        const card = rt.stopWaitCard;
        const request = rt.dependencies.askStopWaitWrapUp;
        if (card?.wrapUpSent !== true && card?.wrapUpPending === true) {
            showStatusNotice(rt, "The wrap-up request is still being sent");
        } else if (card?.wrapUpSent !== true && request === undefined) {
            showStatusNotice(rt, "Could not ask the running turns to wrap up: the resident host does not support it");
        } else if (card?.wrapUpSent !== true && card !== undefined && request !== undefined) {
            const notes = response.response.notes;
            if (notes !== undefined && notes.length > STOP_WAIT_WRAP_UP_NOTES_LIMIT) {
                if (rt.stopWaitCard !== undefined) {
                    rt.stopWaitCard = { ...rt.stopWaitCard, open: true };
                }
                showStatusNotice(rt, `Notes must be ${STOP_WAIT_WRAP_UP_NOTES_LIMIT} characters or fewer`);
                renderState(rt);
            } else {
                rt.stopWaitCard = { ...card, wrapUpPending: true, wrapUpMessage: undefined };
                void request(notes)
                    .then((outcome) => {
                        const current = rt.stopWaitCard;
                        if (current?.key !== card.key) return;
                        if (outcome.type === "ask_stop_wait_wrap_up_done" && outcome.offered.length > 0) {
                            rt.stopWaitCard = { ...current, wrapUpPending: false, wrapUpSent: true };
                            showStatusNotice(rt, "Asked the running turns to wrap up");
                        } else if (outcome.type === "ask_stop_wait_wrap_up_done") {
                            rt.stopWaitCard = {
                                ...current,
                                wrapUpPending: false,
                                wrapUpMessage: "No running turn took the wrap-up request",
                            };
                            showStatusNotice(rt, "No running turn took the wrap-up request");
                        } else if (outcome.type === "ask_stop_wait_wrap_up_refused") {
                            rt.stopWaitCard = { ...current, wrapUpPending: false };
                            showStatusNotice(rt, outcome.message);
                        } else {
                            rt.stopWaitCard = { ...current, wrapUpPending: false };
                            showStatusNotice(rt, "Could not ask the running turns to wrap up: the resident host does not support it");
                        }
                        renderState(rt);
                    })
                    .catch(((error: unknown) => {
                        const current = rt.stopWaitCard;
                        if (current?.key === card.key) {
                            rt.stopWaitCard = { ...current, wrapUpPending: false };
                            renderState(rt);
                        }
                        reportConnectionError(rt, error);
                    }));
            }
        }
    }
    focusActiveSurface(rt);
}

// Cuts the running turns and queued prompts of every session the open stop or update waits on.
export async function stopWaitNow(rt: TuiRuntime): Promise<void> {
    const wait = rt.stopWait;
    const cutStopWait = rt.dependencies.cutStopWait;
    if (wait === undefined || cutStopWait === undefined) return;
    const outcome = await stopNow({ cut: () => cutStopWait(rt.client.agentId) });
    if (outcome.kind === "unsupported") {
        showStatusNotice(rt, "Could not stop the running turns: the resident host cannot cut them");
        return;
    }
    if (outcome.kind === "cut" && outcome.failures.length > 0) {
        showStatusNotice(rt, `Could not stop ${outcome.failures.length} session${outcome.failures.length === 1 ? "" : "s"}: ${outcome.failures[0]?.error ?? ""}`);
    }
}

export function abortFocusedAgent(rt: TuiRuntime): void {
    if (rt.sidebar.isFocused() && rt.hostedSidebar.pane !== undefined) {
        rt.hostedSidebar.pane.state.abortRequested = true;
        rt.hostedSidebar.pane.state.activity = "stopping";
        void rt.hostedSidebar.pane.client.send({ type: "abort" })
            .catch(((error: unknown) => reportConnectionError(rt, error)));
        return;
    }
    rt.abortRequested = true;
    rt.activity = "stopping";
    sendCommand(rt, { type: "abort" });
}

export function releaseFocusedQueuedPrompts(rt: TuiRuntime, mode: "one" | "all"): void {
    const target = focusedAgentClient(rt);
    if (
        target.supportsHostCapability?.(
            HOST_CAPABILITY_PROMPT_QUEUE_RELEASE,
        ) === false
    ) {
        showStatusNotice(rt, "Queued release needs the current resident host");
        return;
    }
    void target.send({
        type: "release_queued_prompts",
        mode,
    }).catch(((error: unknown) => reportConnectionError(rt, error)));
}

export function hostOwnsPromptQueue(rt: TuiRuntime, target: TuiAgentClient): boolean {
    return target.supportsHostCapability?.(
        HOST_CAPABILITY_PROMPT_QUEUE_RELEASE,
    ) !== false;
}

export function visibleMentions(rt: TuiRuntime): readonly string[] {
    const declared = rt.clientExtensionRegistry
        ?.experimentalHostedAgentAddressing(rt.hostedSidebar.owner);
    return visibleTuiAgentMentions({
        declared,
        hasSidebar: rt.hostedSidebar.pane !== undefined,
        sidebarMention: rt.hostedSidebar.mention,
        extensionMentions: rt.extensionMentions,
    });
}
