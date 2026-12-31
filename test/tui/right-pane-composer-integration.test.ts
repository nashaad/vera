import { expect, mock, test } from "bun:test";
import { createTestRenderer } from "@opentui/core/testing";
import { createTuiComposer } from "../../clients/tui/composer.ts";
import {
    closeComposerContext,
    disposeComposerContexts,
    initializeComposerContexts,
    openComposerContext,
    withComposerContext,
} from "../../clients/tui/main/composer-context.ts";
import type { TuiRuntime } from "../../clients/tui/main/runtime.ts";
import { TuiRightPaneState } from "../../clients/tui/right-pane-state.ts";
import { createTuiState } from "../../clients/tui/state.ts";

const isolated = process.env.VERA_TUI_COMPOSER_ISOLATED_TEST === "1";
let materialize: (path: string) => Promise<{ path: string; source: string; release: () => Promise<void> }>;
let resumedSubmits = 0;

if (isolated) {
    mock.module("../../clients/tui/dropped-image.ts", () => ({
        materializeDroppedImage: (path: string) => materialize(path),
    }));
    mock.module("../../clients/tui/main.ts", () => ({
        focusActiveSurface() {}, renderCommandSuggestions() {}, renderState() {}, renderStatus() {},
        assistantFollowsTools() {}, reseedTranscriptNodes() {}, describeModelPatch() {}, modelPatchSubject() {},
        anyOverlayOpen: () => false, showStatusNotice() {}, reportConnectionError() {},
        IDLE_KEYS_HINT: "", READY_HINT: "", QUESTION_HINT: "", STOPPING_HINT: "", WORKING_HINT: "",
        SESSION_SWITCH_TIMEOUT_MS: 1000, closeSessionFailure() {}, currentDraft() {},
        disconnectedRecoveryHint() {}, reconnectBusyMessage() {}, switchToClient() {},
        recentSessionSaveFailure() {}, removeSessionPickerOption() {}, requestPoolAdmission() {},
        requireIdentifiedClient: (client: unknown) => client,
        watchBackgroundAgents() {}, watchSessionTitle() {}, watchStopWait() {}, watchWorkIndex() {},
        activityFrame() {}, elapsedWorkingTime() {}, shortConnectionFailure() {}, truncateFooterLine() {}, tuiDevInstancePrefix() {},
        defaultModelChangeNotice() {}, isSettingsRetryTrigger: () => false, modelPickerActionOptions() {},
        notifyExtensionSettings() {}, refreshSessionPicker() {}, refreshWorkspaceSidebarRoster() {}, rejectionNotice() {},
        renderSidebarJump() {}, retryMissingAgentSettings() {}, settleExtensionModelSettings() {}, syncConfigurationRequiredRequest() {},
        DIRECT_EXTENSION_COMMAND_TIMEOUT_MS: 1000, activeFlightSurface() {}, applyTimelineTransition() {}, beginCreateSession() {},
        requestCreateSession() {}, beginSessionResume() {}, discardSwitchTarget() {}, isModelShortlisted() {},
        offerMessageToExtensions() {}, openCommandPalette() {}, openConfigurePicker() {}, openHelp() {}, openModelPicker() {},
        openPreferencesList() {}, openResumePicker() {}, openSearchOverlay() {}, openSettingsDestination() {}, openStandingNudges() {},
        openThemePicker() {}, openWorkTab() {}, toggleWorkspaceSidebar() {}, refuseJsonlCommand() {},
        requestCloseSession() {}, requestFocusedPaneClose() {}, requestModelSettingsChange() {}, requestPermissionsChange() {},
        routeVisibleAgentPrompt() {}, runBack() {}, sendCommand() {}, withSessionSwitchDeadline() {},
    }));
    mock.module("../../clients/tui/main/agents-dials.ts", () => ({
        focusedAgentClient: (rt: TuiRuntime) => rt.sidebar.isFocused() ? rt.hostedSidebar.pane!.client : rt.client,
        focusedAgentState: (rt: TuiRuntime) => rt.sidebar.isFocused() ? rt.hostedSidebar.pane!.state.state : rt.state,
        hostOwnsPromptQueue: () => false, focusedUiRequest() {}, closeTransientOverlaysForUiRequest() {},
        setSidebarFocused() {}, openExtensionAgent() {}, modelSettingsForOpenPicker() {},
        releaseFocusedQueuedPrompts() {}, requestAgentCatalog() {}, selectAgent() {},
    }));
    if (process.env.VERA_TUI_COMPOSER_REAL_SIDEBAR !== "1") {
        mock.module("../../clients/tui/main/sidebar-pane.ts", () => ({
            hostedAgentAddressing: () => ({ primary: "vera", secondary: "peer", broadcast: "all" }),
            createTuiEntryNode() {}, mainTranscriptWidth() {}, rememberOpenPaneGroup() {},
        }));
    } else {
        mock.module("../../clients/tui/main/sidebar-transcript.ts", () => ({ noteSidebarHistoryUpdate() {}, renderSidebarTranscript() {} }));
        mock.module("../../clients/tui/main/right-pane.ts", () => ({ openRightPaneLocalFile() {} }));
        mock.module("../../clients/tui/main/onboarding-wizard-ops.ts", () => ({ wizardTookModelSettings() {} }));
    }
    mock.module("../../clients/tui/main/chrome.ts", () => ({
        adoptFallbackSessionTitle() {}, coreHelpCommands() {}, registeredPaletteEntries() {}, workerFreeAction: () => false,
        applyTerminalTitle() {}, clearSidebarEntryNodes() {}, closeSidebarPane() {}, refreshTerminalTitle() {},
        isSearchLanding: () => false, clearSearchLanding() {}, readStandingNudgeRules: () => [],
    }));
    mock.module("../../clients/tui/main/notices.ts", () => ({ interruptClearsDraft() {}, disarmQuit() {}, showStatusNotice() {} }));
    mock.module("../../clients/tui/main/quit-confirm.ts", () => ({ quitConfirmIsOpen: () => false }));
    if (process.env.VERA_TUI_COMPOSER_REAL_SUBMIT !== "1") {
        mock.module("../../clients/tui/main/submit-prompt.ts", () => ({
            resumePendingImageSubmit() {}, submitPrompt() { resumedSubmits += 1; },
        }));
    } else {
        mock.module("../../clients/tui/main/extension-bridge.ts", () => ({ loadExtensionCommands() {}, requestSkillCommands() {} }));
        mock.module("../../clients/tui/main/extensions-ops.ts", () => ({ openExtensionsList() {}, refreshOpenExtensionsList() {} }));
        mock.module("../../clients/tui/main/plugin-ops.ts", () => ({ runPluginCommand() {} }));
        mock.module("../../clients/tui/main/import-ops.ts", () => ({ importSessionFromTui() {}, openImportPicker() {} }));
        mock.module("../../clients/tui/main/update-ops.ts", () => ({ runUpdateCommand() {} }));
        mock.module("../../clients/tui/main/home-session-name.ts", () => ({ holdHomeSessionName() {} }));
        mock.module("../../clients/tui/main/home-reasoning-effort.ts", () => ({ holdHomeReasoningEffort() {} }));
        mock.module("../../clients/tui/main/model-pickers.ts", () => ({ currentModelLevels() {}, homeNeedsProvider: () => false, noReasoningEffortSettingNotice() {} }));
        mock.module("../../clients/tui/main/onboarding-wizard-ops.ts", () => ({ openOnboardingWizard() {} }));
        mock.module("../../clients/tui/main/diagnostics-ops.ts", () => ({ abortProviderHealthCheck() {}, diagnosticsSnapshot() {}, renderDiagnostics() {}, writeFailureReportFile() {} }));
        mock.module("../../clients/tui/main/late-subagent-notices.ts", () => ({ resumeLateSubagentFollow() {} }));
        mock.module("../../clients/tui/main/manual-reconnect.ts", () => ({ runManualReconnect() {} }));
    }
}

const { attachPastedImage, capturePromptOrigin, offerMessageToExtensions, restorePromptOrigin, routeVisibleAgentPrompt } = isolated
    ? await import("../../clients/tui/main/prompt-routing.ts")
    : {} as typeof import("../../clients/tui/main/prompt-routing.ts");
const { cancelPendingQueueRecall, flushDeferredQueueRecall, markPendingQueueRecallsUnknown, recallNewestQueuedPrompt, settleQueueRecall } = isolated
    ? await import("../../clients/tui/main/queue-recall.ts")
    : {} as typeof import("../../clients/tui/main/queue-recall.ts");

async function runIsolatedTest(name: string): Promise<void> {
    const pattern = `^${name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}$`;
    const child = Bun.spawn([process.execPath, "test", import.meta.path, "--test-name-pattern", pattern], {
        env: {
            ...process.env,
            VERA_TUI_COMPOSER_ISOLATED_TEST: "1",
            ...([
                "@core background rename results settle only their owning chat",
                "an overridden chat uses its own extension addressing",
            ].includes(name) ? { VERA_TUI_COMPOSER_REAL_SIDEBAR: "1" } : {}),
            ...(name.includes("host extension command")
                ? { VERA_TUI_COMPOSER_REAL_SUBMIT: "1" }
                : {}),
        },
        stdout: "pipe",
        stderr: "pipe",
    });
    const [stdout, stderr, exitCode] = await Promise.all([
        new Response(child.stdout).text(),
        new Response(child.stderr).text(),
        child.exited,
    ]);
    if (exitCode !== 0) throw new Error(`Isolated test failed (${exitCode}):\n${stdout}${stderr}`);
    expect(stderr).toContain("1 pass");
}

function isolatedTest(name: string, run: () => void | Promise<void>): void {
    test(name, isolated ? run : () => runIsolatedTest(name));
}

isolatedTest("the isolated composer process uses its quit confirmation mock", async () => {
    const confirmation = await import("../../clients/tui/main/quit-confirm.ts");
    expect(typeof confirmation.beginQuitConfirmation).toBe("undefined");
    expect(confirmation.quitConfirmIsOpen({ sessionCloseConfirm: { quitConfirm: true } } as TuiRuntime)).toBe(false);
});

test("@core composer integration does not replace the quit confirmation module", async () => {
    if (isolated) return;
    await runIsolatedTest("the isolated composer process uses its quit confirmation mock");
    const { beginQuitConfirmation, finishQuitConfirmation, quitConfirmIsOpen } = await import("../../clients/tui/main/quit-confirm.ts");
    expect(typeof beginQuitConfirmation).toBe("function");
    expect(typeof finishQuitConfirmation).toBe("function");
    expect(quitConfirmIsOpen({ sessionCloseConfirm: { quitConfirm: true } } as TuiRuntime)).toBe(true);
});

async function loadLostHost() {
    mock.module("../../clients/tui/main/session-ops.ts", () => ({ refreshHomeSessions() {} }));
    mock.module("../../clients/tui/main/diagnostics-ops.ts", () => ({ requestSessionSettings() {} }));
    mock.module("../../clients/tui/main/extension-bridge.ts", () => ({ sendCommand() {} }));
    mock.module("../../clients/tui/main/render-state.ts", () => ({ renderState() {}, clearTranscriptNodes() {} }));
    mock.module("../../clients/tui/main/agent-updates.ts", () => ({ receiveAgentUpdates() {} }));
    return (await import("../../clients/tui/main/focus-switch.ts")).settleLostHost;
}

async function loadSessionOps() {
    mock.module("../../clients/tui/main/agent-updates.ts", () => ({ receiveAgentUpdates() {} }));
    mock.module("../../clients/tui/main/show-target.ts", () => ({ watchSessionShow() {} }));
    mock.module("../../clients/tui/main/home-restarts.ts", () => ({ dismissHomeRestart() {}, listHomeRestarts() {} }));
    mock.module("../../clients/tui/main/home-session-name.ts", () => ({ applyHeldSessionName() {} }));
    mock.module("../../clients/tui/main/home-reasoning-effort.ts", () => ({ applyHeldReasoningEffort() {} }));
    mock.module("../../clients/tui/main/model-pickers.ts", () => ({ homeNeedsProvider() {}, openProviderPicker() {} }));
    mock.module("../../clients/tui/main/onboarding-wizard-ops.ts", () => ({ openOnboardingWizard() {} }));
    mock.module("../../clients/tui/main/diagnostics-ops.ts", () => ({ requestSessionSettings() {} }));
    mock.module("../../clients/tui/main/extension-bridge.ts", () => ({
        loadExtensionCommands() {}, rejectPendingExtensionSettingsFor() {}, requestSkillCommands() {}, supportsSkillCommands() {},
    }));
    mock.module("../../clients/tui/main/focus-switch.ts", () => ({
        discardCreatedSwitchTarget() {}, discardSwitchTarget() {}, focusActiveSurface() {}, leaveSwitchSource() {},
        recordSessionSwitchOutcome() {}, reportConnectionError() {}, withSessionSwitchDeadline: (_rt: unknown, request: Promise<unknown>) => request,
    }));
    mock.module("../../clients/tui/main/render-state.ts", () => ({ clearTranscriptNodes() {}, renderState() {} }));
    mock.module("../../clients/tui/main/workspace-ops.ts", () => ({
        openCommandPalette() {}, openResumePicker() {}, openSearchOverlay() {}, refreshWorkspaceSidebarRoster() {},
    }));
    mock.module("../../clients/tui/main/pool-admission.ts", () => ({ requestPermissionsChange() {} }));
    mock.module("../../clients/tui/main/history-paging.ts", () => ({ resetHistoryPaging() {} }));
    mock.module("../../clients/tui/main/extension-reveal.ts", () => ({ cancelExtensionReveal() {} }));
    mock.module("../../clients/tui/main/right-pane.ts", () => ({ clearRightPane() {}, closeRightPanePicker() {}, persistRightPane() {}, restoreRightPane() {} }));
    return await import("../../clients/tui/main/session-ops.ts");
}

async function fixture() {
    const setup = await createTestRenderer({ width: 100, height: 24 });
    const main = createTuiComposer(setup.renderer, () => {});
    const calls = { main: [] as unknown[], a: [] as unknown[], b: [] as unknown[] };
    const mainClient = { agentId: "main", workspace: "/work", supportsHostCapability: () => true, send: async (command: unknown) => { calls.main.push(command); } };
    let sendA: (command: unknown) => Promise<void> = async () => {};
    let attachA: (requestId: string, path: string, signal: AbortSignal) => Promise<{ id: string; name: string }> = async () => ({ id: "image-a", name: "a.png" });
    const clientA = { agentId: "a", supportsHostCapability: () => true, send: async (command: unknown) => { calls.a.push(command); await sendA(command); } };
    const clientB = { agentId: "b", supportsHostCapability: () => true, send: async (command: unknown) => { calls.b.push(command); } };
    const paneA = { agentId: "a", client: clientA, state: { state: createTuiState() }, attachImage: (...args: [string, string, AbortSignal]) => attachA(...args) };
    const paneB = { agentId: "b", client: clientB, state: { state: createTuiState() } };
    const attachments = [{ pane: paneA, mention: "peer" }, { pane: paneB, mention: "other" }];
    const rightPane = new TuiRightPaneState();
    const tabA = rightPane.openChat("a", "a");
    const tabB = rightPane.openChat("b", "b");
    let focused = true;
    const hostedSidebar = { attachments, pane: paneA, mention: "peer" };
    const rt = {
        renderer: setup.renderer, composer: main, pendingImages: [], submitAfterImageAttachment: false,
        rightPane, hostedSidebar, client: mainClient, sidebar: { isFocused: () => focused, setFocused: (value: boolean) => { focused = value; } },
        state: createTuiState(), droppedImageReleases: new Map(), shuttingDown: false,
        commandRegistry: { dispatch: () => undefined },
    } as unknown as TuiRuntime;
    initializeComposerContexts(rt, {
        onSubmit() {}, onImagePathPaste() {},
        release(requestId) { const release = rt.droppedImageReleases.get(requestId); if (release !== undefined) void release(); rt.droppedImageReleases.delete(requestId); },
        onCreate() {},
    });
    const a = openComposerContext(rt, tabA);
    const b = openComposerContext(rt, tabB);
    function selectB() {
        rightPane.select(tabB.id);
        hostedSidebar.pane = paneB as typeof paneA;
        hostedSidebar.mention = "other";
    }
    return {
        setup, rt, calls, a, b, tabA, tabB, clientA, paneA, paneB, selectB,
        setSendA(fn: typeof sendA) { sendA = fn; },
        setAttachA(fn: typeof attachA) { attachA = fn; },
        selectA() { rightPane.select(tabA.id); hostedSidebar.pane = paneA; hostedSidebar.mention = "peer"; },
        dispose() { disposeComposerContexts(rt); setup.renderer.destroy(); },
    };
}

async function ticks(): Promise<void> {
    for (let i = 0; i < 12; i += 1) await Promise.resolve();
}

isolatedTest("each chat tracks its own pending rename", async () => {
    const f = await fixture();
    try {
        f.selectA();
        f.rt.pendingSidebarSessionRename = { requestId: "rename-a", client: f.clientA as never };
        f.selectB();
        expect(f.rt.pendingSidebarSessionRename).toBeUndefined();
        f.rt.pendingSidebarSessionRename = { requestId: "rename-b", client: f.paneB.client as never };
        f.selectA();
        expect(f.rt.pendingSidebarSessionRename?.requestId).toBe("rename-a");
        f.selectB();
        expect(f.rt.pendingSidebarSessionRename?.requestId).toBe("rename-b");
    } finally { f.dispose(); }
});

isolatedTest("@core background rename results settle only their owning chat", async () => {
    const { handleSidebarAgentUpdate } = await import("../../clients/tui/main/sidebar-pane.ts");
    const f = await fixture();
    try {
        f.selectA();
        f.a.composer.setComposerText("/rename first");
        const first = capturePromptOrigin(f.rt);
        f.a.composer.clearComposer();
        f.a.pendingRename = {
            requestId: "rename-a", commandText: "/rename first", client: f.clientA as never,
            origin: first, clearedRevision: f.a.revision,
        };
        f.selectB();
        f.b.composer.setComposerText("/rename second");
        const second = capturePromptOrigin(f.rt);
        f.b.composer.clearComposer();
        f.b.pendingRename = {
            requestId: "rename-b", commandText: "/rename second", client: f.paneB.client as never,
            origin: second, clearedRevision: f.b.revision,
        };
        handleSidebarAgentUpdate(f.rt, {
            type: "session_name_rejected", requestId: "rename-a", reason: "invalid",
        } as never, f.paneA as never);
        expect(f.a.composer.plainText).toBe("/rename first");
        expect(f.a.pendingRename).toBeUndefined();
        expect(f.b.composer.plainText).toBe("");
        expect(f.b.pendingRename?.requestId).toBe("rename-b");
        handleSidebarAgentUpdate(f.rt, {
            type: "session_name", requestId: "rename-b", name: "second",
        } as never, f.paneB as never);
        expect(f.b.pendingRename).toBeUndefined();
        expect(f.b.composer.plainText).toBe("");
    } finally { f.dispose(); }
});

isolatedTest("@core a host extension command runs against its originating chat", async () => {
    const { submitPrompt } = await import("../../clients/tui/main/submit-prompt.ts");
    const f = await fixture();
    try {
        const calls: string[] = [];
        Object.assign(f.rt.client, { runExtensionCommand: async () => { calls.push("main"); return { source: "test", body: { kind: "handled" } }; } });
        let resolve!: (result: { source: string; body: { kind: "handled" }; extensionState: { test: { count: number } } }) => void;
        Object.assign(f.paneA.client, {
            runExtensionCommand: () => {
                calls.push("side");
                return new Promise((done) => { resolve = done; });
            },
        });
        f.rt.commandRegistry = {
            dispatch: () => ({ type: "run_extension", origin: "host", source: "test", command: "sample", argumentsText: "" }),
            unknownCommandMessage: () => undefined,
        } as never;
        f.rt.directClientExtensions = [];
        f.rt.state = { ...f.rt.state, working: true };
        f.selectA();
        f.a.composer.setComposerText("/sample");
        submitPrompt(f.rt);
        f.selectB();
        expect(calls).toEqual(["side"]);
        resolve({ source: "test", body: { kind: "handled" }, extensionState: { test: { count: 1 } } });
        await ticks();
        expect(f.paneA.state.state.extensionState).toEqual({ test: { count: 1 } });
        expect(f.paneB.state.state.extensionState).toBeUndefined();
        expect(f.rt.state.extensionState).toBeUndefined();
    } finally { f.dispose(); }
});

isolatedTest("a host extension command checks its own chat's busy state", async () => {
    const { submitPrompt } = await import("../../clients/tui/main/submit-prompt.ts");
    const f = await fixture();
    try {
        let calls = 0;
        Object.assign(f.paneA.client, { runExtensionCommand: async () => { calls += 1; } });
        f.rt.commandRegistry = {
            dispatch: () => ({ type: "run_extension", origin: "host", source: "test", command: "sample", argumentsText: "" }),
            unknownCommandMessage: () => undefined,
        } as never;
        f.rt.directClientExtensions = [];
        f.paneA.state.state = { ...f.paneA.state.state, working: true };
        f.selectA();
        f.a.composer.setComposerText("/sample");
        submitPrompt(f.rt);
        expect(calls).toBe(0);
        expect(f.a.composer.plainText).toBe("/sample");
    } finally { f.dispose(); }
});

isolatedTest("an unavailable host extension command does not use another chat or overwrite a draft", async () => {
    const { submitPrompt } = await import("../../clients/tui/main/submit-prompt.ts");
    const f = await fixture();
    try {
        let calls = 0;
        Object.assign(f.rt.client, { runExtensionCommand: async () => { calls += 1; } });
        f.rt.commandRegistry = {
            dispatch: () => ({ type: "run_extension", origin: "host", source: "test", command: "sample", argumentsText: "" }),
            unknownCommandMessage: () => undefined,
        } as never;
        f.rt.directClientExtensions = [];
        f.selectA();
        f.a.composer.setComposerText("another draft");
        submitPrompt(f.rt, "/sample");
        expect(calls).toBe(0);
        expect(f.a.composer.plainText).toBe("another draft");
    } finally { f.dispose(); }
});

isolatedTest("a late host extension command result cannot update a reopened chat", async () => {
    const { submitPrompt } = await import("../../clients/tui/main/submit-prompt.ts");
    const f = await fixture();
    try {
        const pending = Promise.withResolvers<{ source: string; body: { kind: "handled" }; extensionState: { test: number } }>();
        Object.assign(f.paneA.client, { runExtensionCommand: () => pending.promise });
        f.rt.commandRegistry = {
            dispatch: () => ({ type: "run_extension", origin: "host", source: "test", command: "sample", argumentsText: "" }),
            unknownCommandMessage: () => undefined,
        } as never;
        f.rt.directClientExtensions = [];
        f.selectA();
        f.a.composer.setComposerText("/sample");
        submitPrompt(f.rt);
        closeComposerContext(f.rt, f.tabA);
        f.rt.rightPane.remove(f.tabA.id);
        const reopened = openComposerContext(f.rt, f.rt.rightPane.openChat("a", "again"));
        reopened.composer.setComposerText("new draft");
        pending.resolve({ source: "test", body: { kind: "handled" }, extensionState: { test: 1 } });
        await ticks();
        expect(f.paneA.state.state.extensionState).toBeUndefined();
        expect(reopened.composer.plainText).toBe("new draft");
    } finally { f.dispose(); }
});

isolatedTest("each chat retains its own quoted text", async () => {
    const f = await fixture();
    try {
        f.selectA();
        f.rt.pendingQuote = { source: "first", text: "alpha" };
        f.selectB();
        expect(f.rt.pendingQuote).toBeUndefined();
        f.rt.pendingQuote = { source: "second", text: "beta" };
        f.selectA();
        expect(f.rt.pendingQuote).toEqual({ source: "first", text: "alpha" });
        f.selectB();
        expect(f.rt.pendingQuote).toEqual({ source: "second", text: "beta" });
    } finally { f.dispose(); }
});

isolatedTest("an overridden chat uses its own extension addressing", async () => {
    const f = await fixture();
    try {
        Object.assign(f.rt.hostedSidebar.attachments[0]!, { owner: "extension-a" });
        Object.assign(f.rt.hostedSidebar.attachments[1]!, { owner: "extension-b" });
        f.rt.hostedSidebar.owner = "extension-b";
        f.rt.clientExtensionRegistry = {
            experimentalHostedAgentAddressing: (owner: string | undefined) => owner === undefined ? undefined : ({
                primary: "vera", secondary: owner, broadcast: "all",
            }),
        } as never;
        f.selectB();
        const origin = withComposerContext(f.rt, f.a, () => capturePromptOrigin(f.rt));
        expect(origin.client).toBe(f.clientA as never);
        expect(origin.addressing.secondary).toBe("extension-a");
        Object.assign(f.rt.hostedSidebar.attachments[0]!, { owner: undefined, mention: undefined });
        f.rt.hostedSidebar.mention = "other-chat";
        const withoutExtension = withComposerContext(f.rt, f.a, () => capturePromptOrigin(f.rt));
        expect(withoutExtension.addressing.secondary).toBe("a");
        expect(withoutExtension.mention).toBeUndefined();
    } finally { f.dispose(); }
});

isolatedTest("interception checks the originating chat's workspace", async () => {
    const f = await fixture();
    try {
        Object.assign(f.paneA.client, { workspace: "/side" });
        let workspace: string | undefined;
        f.rt.clientExtensionRegistry = {
            interceptMessage: (input: { workspace: string }) => {
                workspace = input.workspace;
                return Promise.resolve({ kind: "pass" });
            },
        } as never;
        f.selectA();
        f.a.composer.setComposerText("hello");
        offerMessageToExtensions(f.rt, "hello", capturePromptOrigin(f.rt));
        await ticks();
        expect(workspace).toBe("/side");
    } finally { f.dispose(); }
});

isolatedTest("a failed side send keeps its notice in that chat", async () => {
    const f = await fixture();
    try {
        f.setSendA(async () => { throw new Error("side send failed"); });
        f.selectA();
        f.a.composer.setComposerText("hello");
        const origin = capturePromptOrigin(f.rt);
        expect(routeVisibleAgentPrompt(f.rt, "hello", origin)).toBe(true);
        await ticks();
        expect(f.paneA.state.state.entries.some((entry) => entry.text.includes("side send failed"))).toBe(true);
        expect(f.rt.state.entries.some((entry) => entry.text.includes("side send failed"))).toBe(false);
    } finally { f.dispose(); }
});

isolatedTest("capturing an overridden composer uses its client after selection changes", async () => {
    const f = await fixture();
    try {
        f.selectB();
        const origin = withComposerContext(f.rt, f.a, () => capturePromptOrigin(f.rt));
        expect(Object.is(origin.client, f.clientA)).toBe(true);
        expect(Object.is(origin.side, f.paneA)).toBe(true);
    } finally { f.dispose(); }
});

isolatedTest("intercept completion clears its owner, not an identical selected draft", async () => {
    const f = await fixture();
    try {
        f.a.composer.setComposerText("same text");
        f.b.composer.setComposerText("same text");
        const pending = Promise.withResolvers<{ kind: "handled" }>();
        f.rt.clientExtensionRegistry = { interceptMessage: () => pending.promise } as never;
        const origin = capturePromptOrigin(f.rt, f.a, f.clientA as never);
        offerMessageToExtensions(f.rt, "same text", origin);
        f.selectB();
        pending.resolve({ kind: "handled" });
        await ticks();
        expect(f.a.composer.plainText).toBe("");
        expect(f.b.composer.plainText).toBe("same text");
    } finally { f.dispose(); }
});

isolatedTest("pending interceptors are independent across chats", async () => {
    const f = await fixture();
    try {
        const first = Promise.withResolvers<{ kind: "handled" }>();
        const second = Promise.withResolvers<{ kind: "handled" }>();
        f.rt.clientExtensionRegistry = { interceptMessage: ({ text }: { text: string }) => text === "first" ? first.promise : second.promise } as never;
        f.selectA();
        f.a.composer.setComposerText("first");
        offerMessageToExtensions(f.rt, "first", capturePromptOrigin(f.rt));
        expect(f.rt.messageInterceptPending).toBe(true);
        f.selectB();
        expect(f.rt.messageInterceptPending).toBe(false);
        f.b.composer.setComposerText("second");
        offerMessageToExtensions(f.rt, "second", capturePromptOrigin(f.rt));
        expect(f.rt.messageInterceptPending).toBe(true);
        first.resolve({ kind: "handled" });
        await ticks();
        expect(f.rt.messageInterceptPending).toBe(true);
        expect(f.a.messageInterceptPending).toBe(false);
        second.resolve({ kind: "handled" });
        await ticks();
        expect(f.rt.messageInterceptPending).toBe(false);
        expect(f.a.composer.plainText).toBe("");
        expect(f.b.composer.plainText).toBe("");
    } finally { f.dispose(); }
});

isolatedTest("an edited origin is not cleared when its text returns to the same value", async () => {
    const f = await fixture();
    try {
        f.a.composer.setComposerText("same text");
        const pending = Promise.withResolvers<{ kind: "handled" }>();
        f.rt.clientExtensionRegistry = { interceptMessage: () => pending.promise } as never;
        const origin = capturePromptOrigin(f.rt, f.a, f.clientA as never);
        offerMessageToExtensions(f.rt, "same text", origin);
        f.a.composer.setComposerText("different");
        f.a.composer.setComposerText("same text");
        pending.resolve({ kind: "handled" });
        await ticks();
        expect(f.a.composer.plainText).toBe("same text");
    } finally { f.dispose(); }
});

isolatedTest("an interceptor does not resume an edited draft", async () => {
    const f = await fixture();
    try {
        resumedSubmits = 0;
        f.a.composer.setComposerText("first");
        const pending = Promise.withResolvers<{ kind: "pass" }>();
        f.rt.clientExtensionRegistry = { interceptMessage: () => pending.promise } as never;
        const origin = capturePromptOrigin(f.rt, f.a, f.clientA as never);
        offerMessageToExtensions(f.rt, "first", origin);
        f.a.composer.setComposerText("changed");
        pending.resolve({ kind: "pass" });
        await ticks();
        expect(f.a.composer.plainText).toBe("changed");
        expect(resumedSubmits).toBe(0);
        expect(f.calls.a).toEqual([]);
    } finally { f.dispose(); }
});

isolatedTest("a dropped image belongs to its originating chat after a tab switch", async () => {
    const f = await fixture();
    try {
        f.rt.rightPane.select(f.tabA.id);
        const dropped = Promise.withResolvers<{ path: string; source: string; release: () => Promise<void> }>();
        const attached = Promise.withResolvers<{ id: string; name: string }>();
        let released = 0;
        materialize = () => dropped.promise;
        f.setAttachA(() => attached.promise);
        attachPastedImage(f.rt, "/source/a.png");
        f.selectB();
        dropped.resolve({ path: "/copy/a.png", source: "/source/a.png", release: async () => { released += 1; } });
        await ticks();
        attached.resolve({ id: "image-a", name: "a.png" });
        await ticks();
        expect(f.a.pendingImages).toHaveLength(1);
        expect(f.a.pendingImages[0]?.id).toBe("image-a");
        expect(f.b.pendingImages).toEqual([]);
        expect(released).toBe(1);
    } finally { f.dispose(); }
});

isolatedTest("late materialization releases its file after the chat closes and reopens", async () => {
    const f = await fixture();
    try {
        f.rt.rightPane.select(f.tabA.id);
        const dropped = Promise.withResolvers<{ path: string; source: string; release: () => Promise<void> }>();
        let released = 0;
        materialize = () => dropped.promise;
        attachPastedImage(f.rt, "/source/a.png");
        closeComposerContext(f.rt, f.tabA);
        f.rt.rightPane.remove(f.tabA.id);
        const reopened = openComposerContext(f.rt, f.rt.rightPane.openChat("a", "again"));
        dropped.resolve({ path: "/copy/a.png", source: "/source/a.png", release: async () => { released += 1; } });
        await ticks();
        expect(reopened.pendingImages).toEqual([]);
        expect(released).toBe(1);
    } finally { f.dispose(); }
});

isolatedTest("deferred queue recall returns to its owner without replacing another draft", async () => {
    const f = await fixture();
    try {
        f.selectA();
        f.paneA.state.state = { ...createTuiState(), queuedPrompts: [{ content: "queued text", state: "held" }] } as never;
        expect(recallNewestQueuedPrompt(f.rt)).toBe(true);
        const sent = f.calls.a[0] as { requestId: string };
        f.a.composer.setComposerText("edit in flight");
        f.selectB();
        f.paneB.state.state = { ...createTuiState(), queuedPrompts: [{ content: "other queued text", state: "held" }] } as never;
        f.b.composer.setComposerText("another draft");
        settleQueueRecall(f.rt, { type: "prompt_withdrawn", requestId: sent.requestId, content: "queued text" } as never, f.clientA as never);
        expect(f.b.composer.plainText).toBe("another draft");
        expect(recallNewestQueuedPrompt(f.rt)).toBe(true);
        expect(f.calls.b[0]).toMatchObject({ type: "withdraw_queued_prompt" });
        const other = f.calls.b[0] as { requestId: string };
        settleQueueRecall(f.rt, { type: "prompt_withdrawn", requestId: other.requestId, content: "other queued text" } as never, f.paneB.client as never);
        expect(f.b.composer.plainText).toBe("other queued text\nanother draft");
        f.selectA();
        flushDeferredQueueRecall(f.rt, f.clientA as never);
        expect(f.a.composer.plainText).toBe("queued text\nedit in flight");
        expect(f.b.composer.plainText).toBe("other queued text\nanother draft");
    } finally { f.dispose(); }
});

isolatedTest("@core canceling pending recalls retains an already withdrawn prompt", async () => {
    const f = await fixture();
    try {
        f.selectA();
        f.paneA.state.state = { ...createTuiState(), queuedPrompts: [{ content: "queued", state: "held" }] } as never;
        expect(recallNewestQueuedPrompt(f.rt)).toBe(true);
        const sent = f.calls.a[0] as { requestId: string };
        f.selectB();
        settleQueueRecall(f.rt, { type: "prompt_withdrawn", requestId: sent.requestId, content: "queued" } as never, f.clientA as never);
        cancelPendingQueueRecall(f.rt);
        f.selectA();
        flushDeferredQueueRecall(f.rt, f.clientA as never);
        expect(f.a.composer.plainText).toBe("queued");
    } finally { f.dispose(); }
});

isolatedTest("@core another attachment's withdrawal failure cannot discard a recalled prompt", async () => {
    for (const key of ["queue_withdraw_empty", "queue_withdraw_failed"]) {
        const f = await fixture();
        try {
            f.selectA();
            f.paneA.state.state = { ...createTuiState(), queuedPrompts: [{ content: "queued", state: "held" }] } as never;
            expect(recallNewestQueuedPrompt(f.rt)).toBe(true);
            const sent = f.calls.a[0] as { requestId: string };
            settleQueueRecall(f.rt, { type: "notice", key, count: 1, requestId: "another-attachment", seq: 1 } as never, f.clientA as never);
            settleQueueRecall(f.rt, { type: "prompt_withdrawn", requestId: sent.requestId, content: "queued", seq: 2 } as never, f.clientA as never);
            expect(f.a.composer.plainText).toBe("queued");
        } finally { f.dispose(); }
    }
});

isolatedTest("a matching withdrawal failure releases only its own pending request", async () => {
    for (const key of ["queue_withdraw_empty", "queue_withdraw_failed"]) {
        const f = await fixture();
        try {
            f.selectA();
            f.paneA.state.state = { ...createTuiState(), queuedPrompts: [{ content: "queued", state: "held" }] } as never;
            expect(recallNewestQueuedPrompt(f.rt)).toBe(true);
            const first = f.calls.a[0] as { requestId: string };
            settleQueueRecall(f.rt, { type: "notice", key, count: 1, requestId: first.requestId, seq: 1 } as never, f.clientA as never);
            expect(recallNewestQueuedPrompt(f.rt)).toBe(true);
            const second = f.calls.a[1] as { requestId: string };
            settleQueueRecall(f.rt, { type: "prompt_withdrawn", requestId: second.requestId, content: "queued", seq: 2 } as never, f.clientA as never);
            expect(f.a.composer.plainText).toBe("queued");
        } finally { f.dispose(); }
    }
});

isolatedTest("an older host cannot withdraw a prompt without correlated results", async () => {
    const f = await fixture();
    try {
        f.selectA();
        f.paneA.state.state = { ...createTuiState(), queuedPrompts: [{ content: "queued", state: "held" }] } as never;
        f.clientA.supportsHostCapability = () => false;
        expect(recallNewestQueuedPrompt(f.rt)).toBe(true);
        expect(f.calls.a).toHaveLength(0);
    } finally { f.dispose(); }
});

isolatedTest("a recalled prompt cannot enter a reopened chat with the same client", async () => {
    const f = await fixture();
    try {
        f.selectA();
        f.paneA.state.state = { ...createTuiState(), queuedPrompts: [{ content: "queued", state: "held" }] } as never;
        expect(recallNewestQueuedPrompt(f.rt)).toBe(true);
        const sent = f.calls.a[0] as { requestId: string };
        closeComposerContext(f.rt, f.tabA);
        f.rt.rightPane.remove(f.tabA.id);
        const tab = f.rt.rightPane.openChat("a", "again");
        const reopened = openComposerContext(f.rt, tab);
        settleQueueRecall(f.rt, { type: "prompt_withdrawn", requestId: sent.requestId, content: "queued" } as never, f.clientA as never);
        expect(reopened.composer.plainText).toBe("");
    } finally { f.dispose(); }
});

isolatedTest("@core an unknown withdrawal returns to its reopened chat after reconnect", async () => {
    const f = await fixture();
    try {
        f.selectA();
        f.paneA.state.state = { ...createTuiState(), queuedPrompts: [{ content: "queued", state: "held" }] } as never;
        expect(recallNewestQueuedPrompt(f.rt)).toBe(true);
        const sent = f.calls.a[0] as { requestId: string };
        markPendingQueueRecallsUnknown(f.rt);
        closeComposerContext(f.rt, f.tabA);
        f.rt.rightPane.remove(f.tabA.id);
        const reopened = openComposerContext(f.rt, f.rt.rightPane.openChat("a", "again"));
        settleQueueRecall(f.rt, { type: "prompt_withdrawn", requestId: sent.requestId, content: "queued" } as never, f.clientA as never);
        expect(reopened.composer.plainText).toBe("queued");
    } finally { f.dispose(); }
});

isolatedTest("a withdrawal whose result arrives after host loss still returns to its chat", async () => {
    const f = await fixture();
    try {
        f.rt.sidebar.setFocused(false);
        f.rt.state = { ...createTuiState(), queuedPrompts: [{ content: "queued", state: "held" }] } as never;
        expect(recallNewestQueuedPrompt(f.rt)).toBe(true);
        const sent = f.calls.main[0] as { requestId: string };
        markPendingQueueRecallsUnknown(f.rt);
        settleQueueRecall(f.rt, { type: "prompt_withdrawn", requestId: sent.requestId, content: "queued" } as never, f.rt.client as never);
        expect(f.rt.composer.plainText).toBe("queued");
    } finally { f.dispose(); }
});

isolatedTest("a rejected command restores only its originating chat", async () => {
    const f = await fixture();
    try {
        f.a.composer.setComposerText("/some-command");
        const origin = capturePromptOrigin(f.rt, f.a, f.clientA as never);
        f.a.composer.clearComposer();
        const clearedRevision = f.a.revision;
        f.selectB();
        f.b.composer.setComposerText("other draft");
        expect(restorePromptOrigin(f.rt, origin, clearedRevision, "/some-command")).toBe(true);
        expect(f.a.composer.plainText).toBe("/some-command");
        expect(f.b.composer.plainText).toBe("other draft");
    } finally { f.dispose(); }
});

isolatedTest("@core a rejected command cannot overwrite an edited or closed origin", async () => {
    const f = await fixture();
    try {
        f.a.composer.setComposerText("/some-command");
        const origin = capturePromptOrigin(f.rt, f.a, f.clientA as never);
        f.a.composer.clearComposer();
        const clearedRevision = f.a.revision;
        f.a.composer.setComposerText("new text");
        f.a.composer.clearComposer();
        expect(restorePromptOrigin(f.rt, origin, clearedRevision, "/some-command")).toBe(false);
        const currentRevision = f.a.revision;
        closeComposerContext(f.rt, f.tabA);
        expect(restorePromptOrigin(f.rt, origin, currentRevision, "/some-command")).toBe(false);
    } finally { f.dispose(); }
});

isolatedTest("a failed side-chat creation preserves its draft", async () => {
    const { beginCreateSession } = await loadSessionOps();
    const f = await fixture();
    try {
        f.selectA();
        f.a.composer.setComposerText("draft to keep");
        f.rt.settingsPickerView = { surface: { visible: true } } as never;
        f.rt.sidebarEntryNodes = [{ visible: true }] as never;
        f.rt.dependencies = {} as never;
        beginCreateSession(f.rt);
        expect(f.a.composer.plainText).toBe("draft to keep");
    } finally { f.dispose(); }
});

isolatedTest("a submitted clear command is consumed when creation starts", async () => {
    const { beginCreateSession } = await loadSessionOps();
    const f = await fixture();
    try {
        f.selectA();
        f.a.composer.setComposerText("/clear");
        Object.assign(f.paneA.client, { workspace: "/work" });
        f.rt.settingsPickerView = { surface: { visible: true } } as never;
        f.rt.sidebarEntryNodes = [{ visible: true }] as never;
        f.rt.commandRegistry = { dispatch: () => ({ type: "create_session" }) } as never;
        f.rt.dependencies = { createAgent: async () => { throw new Error("not created"); } } as never;
        beginCreateSession(f.rt);
        await ticks();
        expect(f.a.composer.plainText).toBe("");
    } finally { f.dispose(); }
});

isolatedTest("another chat's recall does not block side-chat creation", async () => {
    const { requestCreateSession } = await loadSessionOps();
    const f = await fixture();
    try {
        f.selectA();
        f.paneA.state.state = { ...f.paneA.state.state, queuedPrompts: [{ state: "held", text: "queued" }] } as never;
        expect(recallNewestQueuedPrompt(f.rt)).toBe(true);
        f.selectB();
        f.b.composer.setComposerText("another draft");
        Object.assign(f.paneB.client, { workspace: "/work" });
        f.rt.settingsPickerView = { surface: { visible: true } } as never;
        f.rt.sidebarEntryNodes = [{ visible: true }] as never;
        let attempts = 0;
        f.rt.dependencies = {
            createAgent: async () => { attempts += 1; throw new Error("not created"); },
        } as never;
        requestCreateSession(f.rt, { sourceDisposition: "keep_running" });
        await ticks();
        expect(attempts).toBe(1);
        expect(f.b.composer.plainText).toBe("another draft");
        f.selectA();
        expect(recallNewestQueuedPrompt(f.rt)).toBe(false);
    } finally { f.dispose(); }
});

isolatedTest("a disconnect does not restore a rename over an edited side draft", async () => {
    const settleLostHost = await loadLostHost();
    const f = await fixture();
    try {
        f.selectA();
        f.a.composer.setComposerText("/rename old");
        const origin = capturePromptOrigin(f.rt);
        f.a.composer.clearComposer();
        f.rt.pendingSidebarSessionRename = {
            requestId: "rename", commandText: "/rename old", client: f.clientA as never,
            origin, clearedRevision: f.a.revision,
        };
        f.a.composer.setComposerText("edited");
        f.a.composer.clearComposer();
        f.selectB();
        f.rt.pendingOneshots = new Map();
        f.rt.queuedUiRequests = [];
        f.rt.queuedConfigurationRequests = [];
        settleLostHost(f.rt, "disconnected");
        expect(f.a.composer.plainText).toBe("");
    } finally { f.dispose(); }
});

isolatedTest("a disconnect restores untouched renames to their owners", async () => {
    const settleLostHost = await loadLostHost();
    const f = await fixture();
    try {
        f.rt.sidebar.setFocused(false);
        f.rt.composer.setComposerText("/rename main");
        const main = capturePromptOrigin(f.rt);
        main.draft.composer.clearComposer();
        f.rt.pendingSessionRename = {
            requestId: "main-rename", commandText: "/rename main", origin: main,
            clearedRevision: main.draft.revision,
        };
        f.rt.sidebar.setFocused(true);
        f.selectA();
        f.a.composer.setComposerText("/rename side");
        const side = capturePromptOrigin(f.rt);
        side.draft.composer.clearComposer();
        f.rt.pendingSidebarSessionRename = {
            requestId: "side-rename", commandText: "/rename side", client: f.clientA as never,
            origin: side, clearedRevision: side.draft.revision,
        };
        f.selectB();
        f.rt.pendingOneshots = new Map();
        f.rt.queuedUiRequests = [];
        f.rt.queuedConfigurationRequests = [];
        settleLostHost(f.rt, "disconnected");
        expect(main.draft.composer.plainText).toBe("/rename main");
        expect(f.a.composer.plainText).toBe("/rename side");
        expect(f.b.composer.plainText).toBe("");
    } finally { f.dispose(); }
});

isolatedTest("a disconnect restores simultaneous renames to both side chats", async () => {
    const settleLostHost = await loadLostHost();
    const f = await fixture();
    try {
        for (const [select, draft, client, text, requestId] of [
            [f.selectA, f.a, f.clientA, "/rename first", "rename-a"],
            [f.selectB, f.b, f.paneB.client, "/rename second", "rename-b"],
        ] as const) {
            select();
            draft.composer.setComposerText(text);
            const origin = capturePromptOrigin(f.rt);
            draft.composer.clearComposer();
            draft.pendingRename = { requestId, commandText: text, client: client as never, origin, clearedRevision: draft.revision };
        }
        f.rt.sidebar.setFocused(false);
        f.rt.pendingOneshots = new Map();
        f.rt.queuedUiRequests = [];
        f.rt.queuedConfigurationRequests = [];
        settleLostHost(f.rt, "disconnected");
        expect(f.a.composer.plainText).toBe("/rename first");
        expect(f.b.composer.plainText).toBe("/rename second");
        expect(f.a.pendingRename).toBeUndefined();
        expect(f.b.pendingRename).toBeUndefined();
    } finally { f.dispose(); }
});

isolatedTest("a disconnect does not restore a rename into a reopened chat", async () => {
    const settleLostHost = await loadLostHost();
    const f = await fixture();
    try {
        f.selectA();
        f.a.composer.setComposerText("/rename old");
        const origin = capturePromptOrigin(f.rt);
        f.a.composer.clearComposer();
        f.rt.pendingSidebarSessionRename = {
            requestId: "rename", commandText: "/rename old", client: f.clientA as never,
            origin, clearedRevision: f.a.revision,
        };
        closeComposerContext(f.rt, f.tabA);
        const reopened = openComposerContext(f.rt, f.tabA);
        f.selectB();
        f.rt.pendingOneshots = new Map();
        f.rt.queuedUiRequests = [];
        f.rt.queuedConfigurationRequests = [];
        settleLostHost(f.rt, "disconnected");
        expect(reopened.composer.plainText).toBe("");
    } finally { f.dispose(); }
});

isolatedTest("a rejected skill restores its original composer after focus changes", async () => {
    const { receiveSkillInvocation } = await import("../../clients/tui/main/extension-bridge.ts");
    const f = await fixture();
    try {
        f.a.composer.setComposerText("/skill");
        const origin = capturePromptOrigin(f.rt, f.a, f.clientA as never);
        f.a.composer.clearComposer();
        f.rt.pendingSkillInvocations = new Map([["request", { prompt: "/skill", origin, clearedRevision: f.a.revision }]]);
        f.selectB();
        f.b.composer.setComposerText("other draft");
        receiveSkillInvocation(f.rt, { type: "skill_invocation_rejected", requestId: "request", name: "skill", reason: "not found", seq: 1 });
        expect(f.a.composer.plainText).toBe("/skill");
        expect(f.b.composer.plainText).toBe("other draft");
    } finally { f.dispose(); }
});

isolatedTest("@core pending sends are independent across chats", async () => {
    const f = await fixture();
    try {
        const pending = Promise.withResolvers<void>();
        f.setSendA(() => pending.promise);
        f.selectA();
        f.a.composer.setComposerText("first");
        routeVisibleAgentPrompt(f.rt, "first", capturePromptOrigin(f.rt));
        await ticks();
        expect(f.rt.sidebarPromptSubmitting).toBe(true);
        f.selectB();
        expect(f.rt.sidebarPromptSubmitting).toBe(false);
        f.b.composer.setComposerText("second");
        routeVisibleAgentPrompt(f.rt, "second", capturePromptOrigin(f.rt));
        await ticks();
        expect(f.calls.b[0]).toMatchObject({ type: "prompt", content: "second" });
        expect(f.a.sidebarPromptSubmitting).toBe(true);
        pending.resolve();
        await ticks();
        expect(f.a.sidebarPromptSubmitting).toBe(false);
    } finally { f.dispose(); }
});

isolatedTest("a deferred broadcast keeps both recipients and does not clear an edited draft", async () => {
    const f = await fixture();
    try {
        const sent = Promise.withResolvers<void>();
        f.setSendA(() => sent.promise);
        f.a.composer.setComposerText("@all hello");
        const origin = capturePromptOrigin(f.rt, f.a, f.clientA as never);
        expect(routeVisibleAgentPrompt(f.rt, "@all hello", origin)).toBe(true);
        await ticks();
        f.selectB();
        f.b.composer.setComposerText("other draft");
        f.a.composer.setComposerText("edited draft");
        sent.resolve();
        await ticks();
        expect(f.calls.a).toEqual([{ type: "prompt", content: "hello" }]);
        expect(f.calls.main).toEqual([{ type: "prompt", content: "hello" }]);
        expect(f.a.composer.plainText).toBe("edited draft");
        expect(f.b.composer.plainText).toBe("other draft");
    } finally { f.dispose(); }
});
