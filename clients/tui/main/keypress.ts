import { openInspectEditor } from "./inspect-editor.ts";
import { isToolApprovalUiRequestUpdate, isUserQuestionUiRequestUpdate } from "../../../src/engine/protocol.ts";
import { handleTuiAdmissionDialogKey } from "../admission-dialog.ts";
import { reanchorTranscriptWindowAboveView, settleTranscriptScrollState } from "./transcript-nodes.ts";
import { handleTuiCommandPaletteKey } from "../command-palette.ts";
import { handleTuiModelSwitcherKey } from "../model-switcher.ts";
import { startCatalogRefreshSweep } from "./pool-admission.ts";
import { applyModelSwitcherSelection, openBrowseFromSwitcher, openModelSwitcher, switcherNeedsProviders, toggleModelSwitcherFavorite } from "../main/model-switcher-ops.ts";
import { tuiArgumentCompletion, tuiWithArgument } from "../commands.ts";
import { composeSuggesterDismissalKey } from "../compose-suggester.ts";
import { DIAGNOSTICS_SCOPES, handleTuiDiagnosticsDialogKey } from "../diagnostics-dialog.ts";
import { handleDialStripKey } from "../dials.ts";
import { handleTuiHelpKey } from "../help.ts";
import { isHomeClient } from "../home-client.ts";
import { handleHomeKey, homeTypedCharacter } from "../home-screen.ts";
import { handleWizardKey, wizardFieldIsOpen } from "../onboarding-wizard.ts";
import { onboardingInput } from "./model-pickers.ts";
import { runOnboardingWizardAction, updateWizardSession } from "./onboarding-wizard-ops.ts";
import { parseRawInputEvent, tuiInterruptAction } from "../interrupt.ts";
import { isJsonlViewClient, isWorkerFreeClient } from "../jsonl-view-client.ts";
import { handleJumpMenuKey } from "../jump.ts";
import { activeTuiKeymap, isTuiComposerClearKey, tuiBindingId, tuiComposerWordDeleteDirection } from "../keymap.ts";
import { DOUBLE_ESCAPE_REWIND_WINDOW_MS, abortProviderHealthCheck, activeCompletion, activeComposeSuggester, activeFlightSurface, activeOverlayFocus, anyOverlayOpen, applyProviderFormTransition, applyRequestOptionsEditorTransition, applySecretPromptTransition, applySessionRenamePromptTransition, applyOverrideCaution, applyOverridesReset, applySettingsPickerTransition, applyTimelineTransition, availableCommandCompletion, availableCommandSuggestions, beginCreateSession, beginParkToJsonl, beginSessionTrash, closeAdmissionDialog, closeJumpMenu, cycleLiveSession, diagnosticsSnapshot, dialogAdmission, focusActiveSurface, toggleWorkspaceSidebar, forgetProviderCredential, hideModeToast, leaveJsonlCommandMode, modeToastTakesEscape, openCommandPalette, openJumpMenuOverlay, openModelPicker, openResumePicker, openSearchOverlay, renderCommandSuggestions, renderDiagnostics, renderJumpMenu, renderJumpToBottom, renderState, renderStatus, reportConnectionError, requestCloseSession, requestCreateSession, requestPermissionsChange, requestPoolAdmission, resumeJsonlView, returnToHome, runHomeAction, runJumpTo, runPaletteAction, runSearchOverlayAction, runWorkTabAction, sendCommand, showStatusNotice, startProviderHealthCheck, submitPrompt, verificationConsoleRows } from "../main.ts";
import { abortFocusedAgent, answerStopWaitCard, closeDials, commitDials, focusedAbortRequested, focusedAgentCanAbort, focusedAgentClient, focusedAgentState, focusedUiRequest, openDials, releaseFocusedQueuedPrompts, startAutoModeAnimation, stopAutoModeAnimation, selectAgent } from "../main/agents-dials.ts";
import { isStopWaitCardUpdate, stopWaitCardUpdate } from "../stop-wait.ts";
import { cancelUpdateFromKey } from "./update-ops.ts";
import { captureExtensionInvocation, conversationChanged } from "./extension-invocation.ts";
import { adoptStandingNudgesState } from "../main/chrome.ts";
import { closeRightPaneTab, cycleRightPaneTab, handleRightPanePickerKey, openRightPanePicker, retryRightPaneTab, toggleRightPaneFocus } from "./right-pane.ts";
import { renderSidebarAgent } from "../main/sidebar-pane.ts";
import { handleTuiPermissionsConfirmKey } from "../permissions-confirm.ts";
import { handleTuiPreferencesListKey } from "../preferences-list.ts";
import { handleFooterEditorKey } from "../footer-editor.ts";
import { applyFooterEditorTransition } from "../main/footer-editor-ops.ts";
import { handleTuiProviderForgetConfirmKey } from "../provider-forget-confirm.ts";
import { handleTuiOverridesResetConfirmKey } from "../overrides-reset-confirm.ts";
import { jsonlViewKeyAction } from "../resume-overlay.ts";
import { handleSearchOverlayKey, updateSearchOverlayText } from "../search-overlay.ts";
import { handleTuiAnimationsPreviewKey } from "../animations-preview.ts";
import { handleTuiSessionTrashConfirmKey } from "../session-trash-confirm.ts";
import { handleTuiSettingsPickerKey, tuiPickerViewportRows, type TuiExtensionPickerTransition, type TuiSettingsPickerTransition } from "../settings-picker.ts";
import { applyExtensionsListKey } from "./extensions-ops.ts";
import { handleTuiStandingNudgesKey } from "../standing-nudges.ts";
import { appendTuiNotice, toggleTuiThinking, toggleTuiToolDetails } from "../state.ts";
import { armQuit, disarmQuit, interruptClearsDraft, quitArmedNow, updateTranscriptScrollFollow } from "./notices.ts";
import { resumeTuiTranscriptFollow } from "../transcript-scroll.ts";
import { restartLostHost } from "./restart-lost-host.ts";
import { toggleDictation } from "./dictation-ops.ts";
import { beginQuitConfirmation, finishQuitConfirmation, quitConfirmIsOpen } from "./quit-confirm.ts";
import { handleTuiTimelineKey, startTuiTimelinePicker } from "../timeline-picker.ts";
import { handleWorkTabKey } from "../work-tab.ts";
import type { TuiRuntime } from "./runtime.ts";
import type { KeyEvent } from "@opentui/core";
import { randomUUID } from "node:crypto";
import { clearTranscriptAnchorPadding, transcriptFollowsBottom } from "./transcript-nodes.ts";
import { resumeLateSubagentFollow } from "./late-subagent-notices.ts";

const ENTER_ROUTE_LOG_INTERVAL_MS = 250;

function recordEnterRoutingState(
    rt: TuiRuntime,
    key: KeyEvent,
    inputAt: number,
): void {
    if (
        (key.name !== "enter" && key.name !== "return")
        || key.ctrl
        || key.shift
        || key.meta
        || key.super
        || key.hyper
    ) {
        return;
    }
    if (
        rt.lastComposerEnterRecordAt !== undefined
        && inputAt - rt.lastComposerEnterRecordAt < ENTER_ROUTE_LOG_INTERVAL_MS
    ) {
        return;
    }
    rt.lastComposerEnterRecordAt = inputAt;
    const focusedRenderable = rt.renderer.currentFocusedRenderable;
    rt.flightRecorder?.record({
        type: "composer_enter_routing",
        surface: activeFlightSurface(rt),
        focusTargetId: focusedRenderable?.id ?? null,
        composerFocused: rt.composer.focused,
        composerOwnsFocus: focusedRenderable === rt.composer,
        recordedFocusSurface: rt.recordedFocusSurface ?? null,
        defaultPrevented: key.defaultPrevented,
        propagationStopped: key.propagationStopped,
        commandSuggestionsVisible: rt.commandSuggestionsBox.visible,
        argumentSuggestionCount: rt.argumentSuggestions.length,
        composeSuggesterActive: activeComposeSuggester(rt) !== undefined,
        sessionSwitchPending: rt.sessionSwitchPending,
        connectionFailed: rt.connectionFailed,
        promptSubmitting: rt.promptSubmitting,
        reconnectBootQuestion: rt.reconnectBootQuestion !== undefined,
    });
}

export function applyTranscriptScroll(rt: TuiRuntime, binding: string | undefined): boolean {
    if (rt.rightPane.documentFocused && rt.rightPane.selected?.kind === "document" && rt.sidebar.isShown()) {
        const page = Math.max(1, Math.floor(rt.sidebar.content.viewport.height / 2));
        const amount = binding === "scroll_line_up" ? -1 : binding === "scroll_line_down" ? 1
            : binding === "scroll_half_page_up" ? -page : binding === "scroll_half_page_down" ? page : undefined;
        if (binding === "jump_to_bottom") rt.sidebar.content.scrollTo(rt.sidebar.content.scrollHeight);
        else if (amount !== undefined) rt.sidebar.content.scrollBy(amount);
        else return false;
        return true;
    }
    const scrollLines = binding === "scroll_line_up"
        ? -1
        : binding === "scroll_line_down"
        ? 1
        : binding === "scroll_half_page_up"
        ? -Math.max(1, Math.floor(rt.transcript.viewport.height / 2))
        : binding === "scroll_half_page_down"
        ? Math.max(1, Math.floor(rt.transcript.viewport.height / 2))
        : undefined;
    if (binding !== "jump_to_bottom" && scrollLines === undefined) {
        return false;
    }
    rt.transcriptResizeAnchor = undefined;
    if (scrollLines === undefined || scrollLines > 0) {
        clearTranscriptAnchorPadding(rt);
    }
    if (scrollLines !== undefined && scrollLines < 0) {
        rt.historyPaging.needsScroll = false;
    }
    rt.historyPaging.anchor = undefined;
    settleTranscriptScrollState(rt);
    if (scrollLines === undefined) {
        if (rt.state.lateSubagentUpdates !== undefined) {
            resumeLateSubagentFollow(rt);
            renderStatus(rt);
        } else {
            resumeTuiTranscriptFollow(rt.transcript);
            renderJumpToBottom(rt, false);
        }
    } else {
        const previousTop = rt.transcript.scrollTop;
        rt.transcript.scrollBy(scrollLines);
        updateTranscriptScrollFollow(rt, previousTop, scrollLines < 0 ? "up" : "down");
        reanchorTranscriptWindowAboveView(rt);
    }
    return true;
}

export function handleKeypress(rt: TuiRuntime, key: KeyEvent): void {
    if (handleRightPanePickerKey(rt, key)) return;
    const inputAt = Date.now();
    if (inputAt - rt.lastInputRecordAt >= 250) {
        rt.lastInputRecordAt = inputAt;
        rt.flightRecorder?.record({
            type: "raw_input_received",
            surface: activeFlightSurface(rt),
            control: key.ctrl || key.meta || key.super || key.hyper,
        });
        queueMicrotask(() => {
            if (rt.shuttingDown) return;
            rt.flightRecorder?.record({
                type: "composer_observed",
                characters: Array.from(rt.composer.expandedText()).length,
                surface: activeFlightSurface(rt),
            });
        });
    }
    recordEnterRoutingState(rt, key, inputAt);
    const previousIdleEscapeAt = rt.lastIdleEscapeAt;
    rt.lastIdleEscapeAt = undefined;
    if (rt.modelPrefixPending) {
        rt.modelPrefixPending = false;
        renderStatus(rt);
        if (!anyOverlayOpen(rt) && !rt.sessionSwitchPending
            && parseRawInputEvent(key)?.type !== "interrupt") {
            key.preventDefault();
            key.stopPropagation();
            const after = tuiBindingId("model_prefix", key);
            // A closed file has no model to switch; the sidebar and detach still apply there.
            const fileView = isJsonlViewClient(rt.client);
            if (after === "model_prefix_open" && !fileView) openModelSwitcher(rt);
            if (after === "model_prefix_keys" && !fileView) {
                rt.keysCardOpen = !rt.keysCardOpen;
                renderStatus(rt);
            }
            if (after === "model_prefix_sidebar") toggleWorkspaceSidebar(rt);
            if (after === "model_prefix_file") void openRightPanePicker(rt);
            if (after === "model_prefix_pane_focus") toggleRightPaneFocus(rt);
            if (after === "model_prefix_tab_next") cycleRightPaneTab(rt, 1);
            if (after === "model_prefix_tab_prev") cycleRightPaneTab(rt, -1);
            if (after === "model_prefix_tab_close") closeRightPaneTab(rt);
            if (after === "model_prefix_tab_retry") retryRightPaneTab(rt);
            // Detach leaves the conversation running in the host: the destroy
            // path releases the attachment instead of stopping it.
            if (after === "model_prefix_detach") {
                disarmQuit(rt);
                rt.keepRunningOnExit = true;
                rt.renderer.destroy();
            }
            return;
        }
    }
    if (tuiBindingId("global", key) === "open_model_prefix"
        && !anyOverlayOpen(rt) && !rt.sessionSwitchPending) {
        key.preventDefault();
        key.stopPropagation();
        rt.modelPrefixPending = true;
        renderStatus(rt);
        return;
    }
    if (rt.rightPane.documentFocused && rt.sidebar.isShown() && !anyOverlayOpen(rt)
        && !rt.sessionSwitchPending && !rt.reconnectBootQuestion && !rt.onboardingWizard
        && !key.ctrl && !key.meta && !key.shift && !key.super && !key.hyper
        && (key.name === "escape" || key.name === "left" || key.name === "right")) {
        key.preventDefault();
        key.stopPropagation();
        if (key.name === "escape") void openRightPanePicker(rt);
        else cycleRightPaneTab(rt, key.name === "left" ? -1 : 1);
        return;
    }
    if (rt.reconnectBootQuestion !== undefined) {
        const question = rt.reconnectBootQuestion;
        const result = rt.questionView.handleKey(question.update, key);
        if (result.handled) {
            key.preventDefault();
            key.stopPropagation();
            if (result.response !== undefined) question.answer(result.response);
            renderState(rt);
            return;
        }
    }
    if (
        rt.onboardingWizard !== undefined
        && parseRawInputEvent(key)?.type !== "interrupt"
    ) {
        const transition = handleWizardKey(
            onboardingInput(rt),
            rt.onboardingWizard,
            key,
        );
        if (transition.handled) {
            key.preventDefault();
            key.stopPropagation();
            if (transition.session !== undefined) {
                updateWizardSession(rt, transition.session);
            }
            if (transition.action !== undefined) {
                runOnboardingWizardAction(rt, transition.action);
            }
            return;
        }
        if (wizardFieldIsOpen(onboardingInput(rt), rt.onboardingWizard)) {
            key.preventDefault();
            key.stopPropagation();
            updateWizardSession(rt, {
                ...rt.onboardingWizard,
                key: rt.onboardingWizardView.handleFieldKey(key),
            });
            return;
        }
    }
    if (
        isJsonlViewClient(rt.client)
        && rt.jsonlCommandMode
        && key.name === "escape"
        && !key.ctrl
        && !key.shift
        && !key.meta
        && !key.super
        && !key.hyper
    ) {
        key.preventDefault();
        key.stopPropagation();
        leaveJsonlCommandMode(rt);
        return;
    }
    if (
        isHomeClient(rt.client) && rt.homeCommandMode
        && key.name === "escape" && !key.ctrl && !key.shift && !key.meta
        && !key.super && !key.hyper && !anyOverlayOpen(rt)
    ) {
        key.preventDefault();
        key.stopPropagation();
        rt.homeCommandMode = false;
        rt.composer.clearComposer();
        focusActiveSurface(rt);
        renderState(rt);
        return;
    }
    if (
        isHomeClient(rt.client)
        && rt.sessionSwitchPending
        && rt.homeTypedText !== undefined
        && parseRawInputEvent(key)?.type !== "interrupt"
    ) {
        const typed = homeTypedCharacter(key);
        if (typed !== undefined || key.name === "backspace") {
            rt.homeTypedText = typed === undefined
                ? rt.homeTypedText.slice(0, -1)
                : rt.homeTypedText + typed;
            key.preventDefault();
            key.stopPropagation();
            return;
        }
        if (
            (key.name === "return" || key.name === "enter")
            && !key.ctrl && !key.meta && !key.shift && !key.super
            && !key.hyper
        ) {
            rt.homeSubmitPending = true;
            key.preventDefault();
            key.stopPropagation();
            return;
        }
    }
    if (
        isHomeClient(rt.client)
        && !rt.homeCommandMode
        && !rt.sessionSwitchPending
        && !rt.commandPaletteView.surface.visible
        && !anyOverlayOpen(rt)
        && parseRawInputEvent(key)?.type !== "interrupt"
    ) {
        const transition = handleHomeKey(rt.homeState, key);
        if (transition.handled) {
            key.preventDefault();
            key.stopPropagation();
            if (transition.state !== undefined) {
                rt.homeState = transition.state;
                rt.homeView.update(rt.homeState);
                rt.renderer.requestRender();
            }
            if (transition.action !== undefined) {
                runHomeAction(rt, transition.action);
            }
            return;
        }
    }
    if (
        isJsonlViewClient(rt.client)
        && !rt.jsonlCommandMode
        && !rt.commandPaletteView.surface.visible
        && !anyOverlayOpen(rt)
        && parseRawInputEvent(key)?.type !== "interrupt"
    ) {
        const jsonlAction = jsonlViewKeyAction(key, {
            conversationBinding: tuiBindingId("conversation", key),
            globalBinding: tuiBindingId("global", key),
            workspaceBinding: tuiBindingId("workspace", key),
        });
        if (jsonlAction === "scroll") {
            key.preventDefault();
            key.stopPropagation();
            applyTranscriptScroll(rt, tuiBindingId("conversation", key));
            return;
        }
        if (jsonlAction === "resume") {
            key.preventDefault();
            key.stopPropagation();
            resumeJsonlView(rt);
            return;
        }
        if (jsonlAction === "resume_picker") {
            key.preventDefault();
            key.stopPropagation();
            openResumePicker(rt);
            return;
        }
        if (jsonlAction === "new_session") {
            key.preventDefault();
            key.stopPropagation();
            beginCreateSession(rt, "keep_running");
            return;
        }
        if (jsonlAction === "type") {
            key.preventDefault();
            key.stopPropagation();
            rt.composer.setComposerText(
                key.name === "space" ? " " : (key.sequence ?? key.name),
            );
            resumeJsonlView(rt);
            return;
        }
        if (jsonlAction === "home") {
            key.preventDefault();
            key.stopPropagation();
            returnToHome(rt);
            return;
        }
        if (jsonlAction === "command") {
            key.preventDefault();
            key.stopPropagation();
            rt.jsonlCommandMode = true;
            rt.composer.setComposerText("/");
            renderCommandSuggestions(rt);
            renderState(rt);
            focusActiveSurface(rt);
            return;
        }
        if (
            jsonlAction === "toggle_sidebar"
            || jsonlAction === "cycle_session"
            || jsonlAction === "palette"
            || jsonlAction === "search"
        ) {
        } else if (jsonlAction === "block") {
            key.preventDefault();
            key.stopPropagation();
            return;
        }
    }
    if (parseRawInputEvent(key)?.type === "open_palette") {
        key.preventDefault();
        key.stopPropagation();
        if (rt.commandPalette !== undefined) {
            rt.commandPalette = undefined;
            rt.commandPaletteView.surface.visible = false;
            rt.composer.focus();
            renderState(rt);
            return;
        }
        if (!rt.sessionSwitchPending && !anyOverlayOpen(rt)) {
            openCommandPalette(rt);
        }
        return;
    }
    if (
        isTuiComposerClearKey(key)
        && rt.composer.focused
        && rt.composer.plainText.length > 0
        && !anyOverlayOpen(rt)
    ) {
        key.preventDefault();
        key.stopPropagation();
        rt.composer.clearComposer();
        renderCommandSuggestions(rt);
        renderState(rt);
        return;
    }
    const wordDeleteDirection = tuiComposerWordDeleteDirection(key);
    if (
        wordDeleteDirection !== undefined
        && rt.composer.focused
        && rt.composer.plainText.length > 0
        && !anyOverlayOpen(rt)
    ) {
        key.preventDefault();
        key.stopPropagation();
        if (wordDeleteDirection === "backward") {
            rt.composer.deleteWordBackward();
        } else {
            rt.composer.deleteWordForward();
        }
        renderCommandSuggestions(rt);
        renderState(rt);
        return;
    }
    if (
        quitArmedNow(rt)
        && key.name === "escape"
        && !key.ctrl
        && !key.shift
        && !key.meta
    ) {
        key.preventDefault();
        key.stopPropagation();
        disarmQuit(rt);
        renderStatus(rt);
        return;
    }
    if (parseRawInputEvent(key)?.type === "interrupt") {
        if (rt.sessionTrashPending) {
            key.preventDefault();
            key.stopPropagation();
            return;
        }
        if (quitConfirmIsOpen(rt)) {
            key.preventDefault();
            key.stopPropagation();
            finishQuitConfirmation(rt, false);
            return;
        }
        if (interruptClearsDraft(rt)) {
            key.preventDefault();
            key.stopPropagation();
            // Clearing a draft starts the two-press quit over.
            disarmQuit(rt);
            rt.composer.clearComposer();
            renderCommandSuggestions(rt);
            renderState(rt);
            return;
        }
        const action = tuiInterruptAction(
            key,
            focusedAgentState(rt).working,
            focusedAbortRequested(rt),
            focusedAgentState(rt).compactingSince !== undefined,
            rt.quitArmed === true,
        );
        key.preventDefault();
        key.stopPropagation();
        if (action === "quit") {
            disarmQuit(rt);
            void beginQuitConfirmation(rt);
        } else if (action === "arm_quit") {
            armQuit(rt);
        } else if (action === "abort") {
            disarmQuit(rt);
            abortFocusedAgent(rt);
            renderStatus(rt);
        }
        return;
    }

    if (rt.jumpMenu !== undefined) {
        key.preventDefault();
        key.stopPropagation();
        const action = handleJumpMenuKey(rt.jumpMenu, key.name);
        if (action.kind === "cancel") {
            closeJumpMenu(rt);
        } else if (action.kind === "jump") {
            runJumpTo(rt, action.row);
        } else {
            rt.jumpMenu = action.state;
            renderJumpMenu(rt);
        }
        return;
    }

    if (rt.dialStrip !== undefined) {
        key.preventDefault();
        key.stopPropagation();
        const action = handleDialStripKey(
            rt.dialStrip,
            key as {
                name: string;
                ctrl?: boolean;
                shift?: boolean;
                sequence?: string;
            },
            tuiBindingId("dials", key),
        );
        if (action.kind === "state") {
            const previousPermission =
                rt.dialStrip.permissionModes[rt.dialStrip.permissionIndex];
            const nextPermission = action.state.permissionModes[
                action.state.permissionIndex
            ];
            rt.dialStrip = action.state;
            if (
                nextPermission === "auto"
                && previousPermission !== "auto"
            ) {
                startAutoModeAnimation(rt);
            } else if (nextPermission !== "auto") {
                stopAutoModeAnimation(rt);
            }
            renderState(rt);
        } else if (action.kind === "cancel") {
            closeDials(rt);
        } else if (action.kind === "commit") {
            commitDials(rt, action.agent, action.permission);
        }
        return;
    }

    if (rt.sessionCloseConfirm !== undefined) {
        const transition = handleTuiSettingsPickerKey(rt.sessionCloseConfirm, key);
        if (transition.handled) {
            key.preventDefault();
            key.stopPropagation();
            if (transition.selection?.kind === "session_close"
                && rt.sessionCloseConfirm.quitConfirm === true) {
                finishQuitConfirmation(rt, transition.selection.sourceDisposition === "keep_running");
            } else if (transition.selection?.kind === "session_close"
                && transition.selection.sourceDisposition === "stop") {
                beginParkToJsonl(rt);
            } else if (transition.state === undefined) {
                const cancelledQuit = rt.sessionCloseConfirm.quitConfirm === true;
                rt.sessionCloseConfirm = undefined;
                if (!cancelledQuit) {
                    rt.state = appendTuiNotice(rt.state, "conversation kept running");
                }
                renderState(rt);
                focusActiveSurface(rt);
            } else {
                rt.sessionCloseConfirm = transition.state;
                renderState(rt);
            }
            return;
        }
    }

    const uiRequest = rt.sessionCloseConfirm === undefined
        ? focusedUiRequest(rt) ?? stopWaitCardUpdate(rt.stopWait, rt.stopWaitCard)
        : undefined;
    if (
        uiRequest !== undefined
        && isUserQuestionUiRequestUpdate(uiRequest)
    ) {
        const result = rt.questionView.handleKey(uiRequest, key);
        if (result.handled) {
            key.preventDefault();
            key.stopPropagation();
            if (isStopWaitCardUpdate(uiRequest)) {
                if (result.response !== undefined) {
                    answerStopWaitCard(rt, result.response);
                }
                renderState(rt);
                return;
            }
            if (result.response !== undefined) {
                void focusedAgentClient(rt).send(result.response)
                    .catch(((error: unknown) => reportConnectionError(rt, error)));
                if (rt.sidebar.isFocused() && rt.hostedSidebar.pane !== undefined) {
                    rt.hostedSidebar.pane.state.activity = "thinking";
                } else {
                    rt.activity = "thinking";
                }
                focusActiveSurface(rt);
            }
            renderState(rt);
            return;
        }
    } else if (
        uiRequest !== undefined
        && isToolApprovalUiRequestUpdate(uiRequest)
    ) {
        const result = rt.approvalView.handleKey(uiRequest, key);
        if (result.handled) {
            key.preventDefault();
            key.stopPropagation();
            if (result.response !== undefined) {
                void focusedAgentClient(rt).send(result.response)
                    .catch(((error: unknown) => reportConnectionError(rt, error)));
                if (rt.sidebar.isFocused() && rt.hostedSidebar.pane !== undefined) {
                    rt.hostedSidebar.pane.state.activity = "thinking";
                } else {
                    rt.activity = "thinking";
                }
                focusActiveSurface(rt);
            }
            if (result.switchToAuto === true) {
                requestPermissionsChange(
                    rt,
                    "auto",
                    focusedAgentClient(rt),
                    "session",
                );
            }
            renderState(rt);
            return;
        }
    }

    if (uiRequest === undefined && rt.experimentalTuiHost.hasModal()
        && rt.experimentalTuiHost.handleKey(key)) {
        key.preventDefault();
        key.stopPropagation();
        if (!rt.experimentalTuiHost.hasModal() && !rt.experimentalTuiHost.hasFocus()) {
            focusActiveSurface(rt);
        }
        return;
    }
    if (uiRequest === undefined
        && rt.experimentalTuiHost.hasFocus()
        && rt.experimentalTuiHost.handleKey(key)) {
        key.preventDefault();
        key.stopPropagation();
        if (!rt.experimentalTuiHost.hasModal() && !rt.experimentalTuiHost.hasFocus()) {
            focusActiveSurface(rt);
        }
        return;
    }

    if (
        !rt.composer.focused
        && activeOverlayFocus(rt) === undefined
        && tuiBindingId("unfocused", key) === "focus_composer"
    ) {
        key.preventDefault();
        key.stopPropagation();
        rt.composer.focus();
        renderState(rt);
        return;
    }

    if (rt.sessionTrashCandidate !== undefined) {
        if (rt.sessionTrashPending) {
            key.preventDefault();
            key.stopPropagation();
            return;
        }
        const result = handleTuiSessionTrashConfirmKey(key);
        key.preventDefault();
        key.stopPropagation();
        if (result !== undefined) {
            if (result === "confirm") {
                beginSessionTrash(rt, rt.sessionTrashCandidate);
            } else {
                rt.sessionTrashCandidate = undefined;
                rt.state = appendTuiNotice(rt.state, "conversation kept");
                focusActiveSurface(rt);
                renderState(rt);
            }
        }
        return;
    }

    if (rt.providerForgetCandidate !== undefined) {
        const result = handleTuiProviderForgetConfirmKey(key);
        key.preventDefault();
        key.stopPropagation();
        if (result === "confirm") {
            forgetProviderCredential(rt, rt.providerForgetCandidate);
        } else if (result === "cancel") {
            const kept = rt.providerForgetCandidate;
            rt.providerForgetCandidate = undefined;
            rt.state = appendTuiNotice(
                rt.state,
                `kept the stored ${kept.label} credential`,
            );
            focusActiveSurface(rt);
            renderState(rt);
        }
        return;
    }

    if (rt.overridesConfirm !== undefined) {
        const result = handleTuiOverridesResetConfirmKey(key);
        key.preventDefault();
        key.stopPropagation();
        const caution = rt.overridesConfirm.kind === "caution";
        if (result === "confirm") {
            if (caution) {
                applyOverrideCaution(rt);
            } else {
                applyOverridesReset(rt);
            }
        } else if (result === "cancel") {
            rt.overridesConfirm = undefined;
            rt.state = appendTuiNotice(
                rt.state,
                caution ? "override not changed" : "overrides kept",
            );
            focusActiveSurface(rt);
            renderState(rt);
        }
        return;
    }

    if (rt.timelinePicker !== undefined) {
        const editorTransition = rt.timelinePickerView.handleEditorKey(
            rt.timelinePicker,
            key,
        );
        const transition = editorTransition.handled
            ? editorTransition
            : handleTuiTimelineKey(rt.timelinePicker, key, randomUUID);
        if (transition.handled) {
            key.preventDefault();
            key.stopPropagation();
            applyTimelineTransition(rt, transition);
            return;
        }
    }

    if (rt.confirmingFullAccess) {
        const result = handleTuiPermissionsConfirmKey(key);
        if (result !== undefined) {
            key.preventDefault();
            key.stopPropagation();
            rt.confirmingFullAccess = false;
            if (result === "confirm") {
                requestPermissionsChange(rt, 
                    "full_access",
                    rt.confirmingFullAccessAgent,
                );
            } else {
                rt.state = appendTuiNotice(rt.state, "full access unchanged");
            }
            rt.confirmingFullAccessAgent = undefined;
            focusActiveSurface(rt);
            renderState(rt);
            return;
        }
    }

    if (rt.admissionDialog !== undefined) {
        key.preventDefault();
        key.stopPropagation();
        const action = handleTuiAdmissionDialogKey(
            rt.admissionDialog,
            dialogAdmission(rt),
            key,
        );
        if (action === undefined) {
            return;
        }
        if (action === "retry") {
            const requestId = requestPoolAdmission(rt, 
                rt.admissionDialog.provider,
                rt.admissionDialog.model,
                true,
            );
            rt.admissionDialog = { ...rt.admissionDialog, requestId };
            renderState(rt);
            return;
        }
        if (action === "hide") {
            closeAdmissionDialog(rt, false);
            return;
        }
        closeAdmissionDialog(rt, dialogAdmission(rt)?.verdict === "added");
        return;
    }

    if (rt.requestOptionsEditor !== undefined) {
        const transition = rt.requestOptionsEditorView.handleKey(
            rt.requestOptionsEditor,
            key,
        );
        if (transition.handled) {
            key.preventDefault();
            key.stopPropagation();
            applyRequestOptionsEditorTransition(rt, transition);
            return;
        }
    }
    if (rt.providerForm !== undefined) {
        const transition = rt.providerFormView.handleKey(rt.providerForm, key);
        if (transition.handled) {
            key.preventDefault();
            key.stopPropagation();
            applyProviderFormTransition(rt, rt.providerForm, transition);
            return;
        }
    }

    if (rt.namePrompt !== undefined) {
        const transition = rt.namePromptView.handleKey(
            rt.namePrompt,
            key,
        );
        if (transition.handled) {
            key.preventDefault();
            key.stopPropagation();
            applySessionRenamePromptTransition(rt, 
                rt.namePrompt,
                transition,
            );
            return;
        }
    }

    if (rt.secretPrompt !== undefined) {
        const transition = rt.secretPromptView.handleKey(rt.secretPrompt, key);
        if (transition.handled) {
            key.preventDefault();
            key.stopPropagation();
            applySecretPromptTransition(rt, rt.secretPrompt, transition);
            return;
        }
    }

    if (rt.standingNudges !== undefined) {
        const editorTransition = rt.standingNudgesView.handleEditorKey(
            rt.standingNudges,
            key,
        );
        if (editorTransition.handled) {
            key.preventDefault();
            key.stopPropagation();
            adoptStandingNudgesState(rt, editorTransition.state);
            renderState(rt);
            focusActiveSurface(rt);
            return;
        }
        if (rt.standingNudgesView.handleViewportKey(key.name)) {
            key.preventDefault();
            key.stopPropagation();
            return;
        }
        const transition = handleTuiStandingNudgesKey(
            rt.standingNudges,
            key,
        );
        if (transition.handled) {
            key.preventDefault();
            key.stopPropagation();
            adoptStandingNudgesState(rt, transition.state);
            if (rt.standingNudges === undefined) {
                rt.standingNudgesView.surface.visible = false;
                rt.composer.focus();
            }
            renderState(rt);
            if (rt.standingNudges !== undefined) focusActiveSurface(rt);
            return;
        }
    }

    if (rt.extensionsList !== undefined) {
        if (applyExtensionsListKey(rt, key)) {
            key.preventDefault();
            key.stopPropagation();
            return;
        }
    }

    if (rt.settingsPicker !== undefined && rt.sessionCloseConfirm === undefined) {
        const focused = focusedAgentState(rt);
        if (
            rt.settingsPicker.kind === "session"
            && rt.settingsPicker.nothingToLeave === true
            && !isWorkerFreeClient(rt.client)
            && (focused.transcriptStarted === true || focused.working
                || focused.compactingSince !== undefined || focused.queuedPrompts.length > 0
                || rt.promptSubmitting || rt.pendingUiRequest !== undefined
                || rt.hostedSidebar.pane !== undefined)
        ) {
            rt.settingsPicker = { ...rt.settingsPicker, nothingToLeave: false };
        }
        const viewportRows = tuiPickerViewportRows(
            rt.renderer,
            rt.settingsPicker,
            verificationConsoleRows(rt),
        );
        let transition:
            | TuiSettingsPickerTransition
            | TuiExtensionPickerTransition;
        if (rt.settingsPicker.kind === "extension") {
            const edited = rt.settingsPickerView.handleExtensionEditorKey(rt.settingsPicker, key);
            transition = edited.handled ? edited : handleTuiSettingsPickerKey(
                rt.settingsPicker, key, viewportRows,
            );
        } else {
            const edited = rt.settingsPickerView.handleEditorKey(
                rt.settingsPicker,
                key,
            );
            transition = edited.handled
                ? edited
                : handleTuiSettingsPickerKey(
                    rt.settingsPicker,
                    key,
                    viewportRows,
                );
        }
        if (transition.handled) {
            key.preventDefault();
            key.stopPropagation();
            applySettingsPickerTransition(rt, transition);
            return;
        }
    }

    if (rt.preferencesList !== undefined) {
        const transition = handleTuiPreferencesListKey(rt.preferencesList, key);
        if (transition.handled) {
            key.preventDefault();
            key.stopPropagation();
            rt.preferencesList = transition.state;
            if (transition.remove !== undefined) {
                sendCommand(rt, {
                    type: transition.remove.kind === "grant"
                        ? "remove_permission_grant"
                        : "remove_permission_preference",
                    requestId: randomUUID(),
                    id: transition.remove.id,
                });
            }
            if (rt.preferencesList === undefined) {
                rt.preferencesListView.surface.visible = false;
                rt.settingsPicker = rt.preferencesListParent;
                rt.preferencesListParent = undefined;
                if (rt.settingsPicker === undefined) {
                    rt.composer.focus();
                } else {
                    rt.settingsPickerView.update(rt.settingsPicker);
                    rt.settingsPickerView.focus();
                }
            }
            renderState(rt);
            return;
        }
    }

    if (rt.footerEditor !== undefined) {
        const transition = handleFooterEditorKey(rt.footerEditor, key);
        if (transition.handled) {
            key.preventDefault();
            key.stopPropagation();
            applyFooterEditorTransition(rt, transition);
            return;
        }
    }

    if (rt.workTab !== undefined) {
        const open = rt.workTab;
        const transition = handleWorkTabKey(open, key);
        if (transition.handled) {
            key.preventDefault();
            key.stopPropagation();
            rt.workTab = transition.state;
            if (transition.action !== undefined) {
                runWorkTabAction(rt, open, transition.action);
            } else {
                renderState(rt);
                focusActiveSurface(rt);
            }
            return;
        }
    }

    if (rt.searchOverlay !== undefined) {
        const structural = handleSearchOverlayKey(rt.searchOverlay, key);
        const transition = structural.handled
            ? structural
            : rt.searchOverlayView.handleInputKey(key)
            ? updateSearchOverlayText(
                structural.state ?? rt.searchOverlay,
                rt.searchOverlayView.inputText(),
                rt.searchOverlayView.inputCursor(),
            )
            : structural;
        if (transition.handled) {
            key.preventDefault();
            key.stopPropagation();
            rt.searchOverlay = transition.state;
            if (transition.action !== undefined) {
                runSearchOverlayAction(rt, transition.action);
            } else {
                renderState(rt);
                focusActiveSurface(rt);
            }
            return;
        }
    }

    if (rt.modelSwitcher !== undefined) {
        const editorTransition = rt.modelSwitcherView.handleEditorKey(
            rt.modelSwitcher,
            key,
        );
        const transition = editorTransition.handled
            ? editorTransition
            : handleTuiModelSwitcherKey(rt.modelSwitcher, key);
        if (transition.handled) {
            key.preventDefault();
            key.stopPropagation();
            rt.modelSwitcher = transition.state;
            if (transition.refreshCatalogs === true) {
                startCatalogRefreshSweep(rt, focusedAgentState(rt).modelSettings?.refreshableProviders ?? []);
            } else if (transition.providers === true) {
                switcherNeedsProviders(rt);
            } else if (transition.browse === true) {
                openBrowseFromSwitcher(rt);
            } else if (transition.selection !== undefined) {
                applyModelSwitcherSelection(rt, transition.selection);
            } else if (transition.favorite !== undefined) {
                toggleModelSwitcherFavorite(rt, transition.favorite);
                focusActiveSurface(rt);
            } else {
                renderState(rt);
                focusActiveSurface(rt);
            }
            return;
        }
    }

    if (rt.commandPalette !== undefined) {
        const editorTransition = rt.commandPaletteView.handleEditorKey(
            rt.commandPalette,
            key,
        );
        const transition = editorTransition.handled
            ? editorTransition
            : handleTuiCommandPaletteKey(rt.commandPalette, key);
        if (transition.handled) {
            key.preventDefault();
            key.stopPropagation();
            rt.commandPalette = transition.state;
            if (transition.selection !== undefined) {
                const selected = transition.selection;
                rt.commandPalette = undefined;
                runPaletteAction(rt, selected);
                focusActiveSurface(rt);
            } else {
                renderState(rt);
                focusActiveSurface(rt);
            }
            return;
        }
    }

    if (rt.help !== undefined) {
        const editorTransition = rt.helpView.handleEditorKey(rt.help, key);
        const transition = editorTransition.handled
            ? editorTransition
            : handleTuiHelpKey(rt.help, key);
        if (transition.handled) {
            key.preventDefault();
            key.stopPropagation();
            rt.help = transition.state;
            renderState(rt);
            focusActiveSurface(rt);
            return;
        }
    }

    if (rt.animationsPreviewOpen && handleTuiAnimationsPreviewKey(key) === "dismiss") {
        key.preventDefault();
        key.stopPropagation();
        rt.animationsPreviewOpen = false;
        focusActiveSurface(rt);
        renderState(rt);
        return;
    }

    if (rt.doctorDialog !== undefined) {
        const action = handleTuiDiagnosticsDialogKey(key);
        if (action !== undefined) {
            key.preventDefault();
            key.stopPropagation();
            if (action === "dismiss") {
                rt.doctorInspectionGeneration += 1;
                rt.doctorDialog = undefined;
                focusActiveSurface(rt);
                renderState(rt);
                return;
            }
            if (action !== "copy") return;
            if (rt.doctorDialog.copyReady === false) {
                return;
            }
            const text = rt.doctorDialog.text;
            void rt.copyText(text).then(() => {
                if (rt.doctorDialog?.text !== text) return;
                rt.doctorDialog = { text, copyStatus: "copied" };
                renderState(rt);
            }).catch(() => {
                if (rt.doctorDialog?.text !== text) return;
                rt.doctorDialog = { text, copyStatus: "failed" };
                renderState(rt);
            });
            return;
        }
    }

    if (rt.extensionsDialog !== undefined) {
        const action = handleTuiDiagnosticsDialogKey(key);
        if (action !== undefined) {
            key.preventDefault();
            key.stopPropagation();
            if (action === "dismiss") {
                rt.extensionsDialog = undefined;
                focusActiveSurface(rt);
                renderState(rt);
                return;
            }
            if (action !== "copy") return;
            if (rt.extensionsDialog.copyReady === false) return;
            const text = rt.extensionsDialog.text;
            void rt.copyText(text).then(() => {
                if (rt.extensionsDialog?.text !== text) return;
                rt.extensionsDialog = { ...rt.extensionsDialog, copyStatus: "copied" };
                renderState(rt);
            }).catch(() => {
                if (rt.extensionsDialog?.text !== text) return;
                rt.extensionsDialog = { ...rt.extensionsDialog, copyStatus: "failed" };
                renderState(rt);
            });
            return;
        }
    }

    if (rt.documentDialog?.editorPath !== undefined
        && tuiBindingId("inspect_document", key) === "inspect_document_action") {
        key.preventDefault();
        key.stopPropagation();
        void openInspectEditor(rt);
        return;
    }
    if (rt.documentDialog?.action !== undefined
        && tuiBindingId("inspect_document", key) === "inspect_document_action") {
        key.preventDefault();
        key.stopPropagation();
        const action = rt.documentDialog.action;
        rt.documentDialog = undefined;
        renderState(rt);
        focusActiveSurface(rt);
        void Promise.resolve().then(() => action.run()).catch((error) => {
            showStatusNotice(rt, String(error));
        });
        return;
    }
    if (rt.documentDialog?.source?.markdown === true
        && tuiBindingId("inspect_document", key) === "inspect_document_source") {
        key.preventDefault();
        key.stopPropagation();
        rt.documentDialog = { ...rt.documentDialog, showSource: rt.documentDialog.showSource !== true };
        renderState(rt);
        return;
    }
    if (rt.documentDialog !== undefined) {
        const action = handleTuiDiagnosticsDialogKey(key);
        if (action !== undefined) {
            key.preventDefault();
            key.stopPropagation();
            if (action === "dismiss") {
                const onClose = rt.documentDialog.onClose;
                rt.documentDialog = undefined;
                onClose?.();
                focusActiveSurface(rt);
                renderState(rt);
                return;
            }
            if (action !== "copy") return;
            if (rt.documentDialog.copyReady === false) return;
            const text = rt.documentDialog.source?.text ?? rt.documentDialog.text;
            void rt.copyText(text).then(() => {
                if (rt.documentDialog === undefined || (rt.documentDialog.source?.text ?? rt.documentDialog.text) !== text) return;
                rt.documentDialog = { ...rt.documentDialog, copyStatus: "copied" };
                renderState(rt);
            }).catch(() => {
                if (rt.documentDialog === undefined || (rt.documentDialog.source?.text ?? rt.documentDialog.text) !== text) return;
                rt.documentDialog = { ...rt.documentDialog, copyStatus: "failed" };
                renderState(rt);
            });
            return;
        }
    }

    if (rt.diagnosticsDialog !== undefined) {
        const action = handleTuiDiagnosticsDialogKey(
            key,
            true,
            true,
            rt.diagnosticsMenu,
        );
        if (action !== undefined) {
            key.preventDefault();
            key.stopPropagation();
            if (action === "consume") return;
            if (action === "previous_scope" || action === "next_scope") {
                const index = DIAGNOSTICS_SCOPES.indexOf(rt.diagnosticsScope);
                const next = Math.max(
                    0,
                    Math.min(
                        DIAGNOSTICS_SCOPES.length - 1,
                        index + (action === "next_scope" ? 1 : -1),
                    ),
                );
                rt.diagnosticsScope = DIAGNOSTICS_SCOPES[next] ?? "session";
                rt.diagnosticsDialog = {
                    ...rt.diagnosticsDialog,
                    scope: rt.diagnosticsScope,
                };
                renderState(rt);
                return;
            }
            if (action === "back") {
                rt.diagnosticsMenu = true;
                renderState(rt);
                focusActiveSurface(rt);
                return;
            }
            if (action === "dismiss") {
                abortProviderHealthCheck(rt);
                rt.providerHealthGeneration += 1;
                rt.diagnosticsGeneration += 1;
                rt.diagnosticsDialog = undefined;
                rt.diagnosticsSessionPath = undefined;
                rt.diagnosticsSessionIdentity = undefined;
                rt.diagnosticsSessionPathResolved = false;
                focusActiveSurface(rt);
                renderState(rt);
                return;
            }
            if (action === "open") {
                rt.diagnosticsMenu = false;
                rt.diagnosticsDialog = {
                    text: renderDiagnostics(rt, {
                        ...diagnosticsSnapshot(rt),
                        sessionPath: rt.diagnosticsSessionPath,
                    }),
                    scope: rt.diagnosticsScope,
                    copyReady: rt.diagnosticsScope === "vera"
                        || rt.diagnosticsSessionPathResolved,
                };
                renderState(rt);
                focusActiveSurface(rt);
                return;
            }
            if (action === "check_health") {
                void startProviderHealthCheck(rt);
                return;
            }
            if (rt.diagnosticsDialog.copyReady === false) {
                return;
            }
            const text = rt.diagnosticsDialog.text;
            void rt.copyText(text).then(() => {
                if (rt.diagnosticsDialog?.text !== text) return;
                rt.diagnosticsDialog = {
                    ...rt.diagnosticsDialog,
                    copyStatus: "copied",
                };
                renderState(rt);
            }).catch(() => {
                if (rt.diagnosticsDialog?.text !== text) return;
                rt.diagnosticsDialog = {
                    ...rt.diagnosticsDialog,
                    copyStatus: "failed",
                };
                renderState(rt);
            });
            return;
        }
    }

    if (
        rt.argumentSuggestions.length > 0
        && rt.commandSuggestionsBox.visible
        && !key.ctrl
        && !key.meta
        && !key.super
        && !key.hyper
        && !key.shift
    ) {
        if (key.name === "up" || key.name === "down") {
            key.preventDefault();
            key.stopPropagation();
            rt.commandSuggestionIndex = key.name === "up"
                ? Math.max(0, rt.commandSuggestionIndex - 1)
                : Math.min(
                    rt.argumentSuggestions.length - 1,
                    rt.commandSuggestionIndex + 1,
                );
            renderCommandSuggestions(rt);
            return;
        }
        if (key.name === "return" || key.name === "enter") {
            const typed = activeCompletion(rt)?.prefix;
            const selected = rt.argumentSuggestions[rt.commandSuggestionIndex];
            if (
                selected !== undefined
                && selected.toLowerCase() !== typed?.toLowerCase()
            ) {
                key.preventDefault();
                key.stopPropagation();
                rt.composer.setComposerText(
                    tuiWithArgument(rt.composer.plainText, selected),
                );
                renderCommandSuggestions(rt);
                return;
            }
        }
    }

    if (
        rt.composer.plainText === "/"
        && rt.commandSuggestionsBox.visible
        && !key.ctrl
        && !key.meta
        && !key.super
        && !key.hyper
        && !key.shift
    ) {
        const suggestions = availableCommandSuggestions(rt, "/");
        if (key.name === "up" || key.name === "k") {
            key.preventDefault();
            key.stopPropagation();
            rt.commandSuggestionIndex = Math.max(0, rt.commandSuggestionIndex - 1);
            rt.commandSuggestionMoved = true;
            renderCommandSuggestions(rt);
            return;
        }
        if (key.name === "down" || key.name === "j") {
            key.preventDefault();
            key.stopPropagation();
            rt.commandSuggestionIndex = Math.min(
                suggestions.length - 1,
                rt.commandSuggestionIndex + 1,
            );
            rt.commandSuggestionMoved = true;
            renderCommandSuggestions(rt);
            return;
        }
        const runs = key.name === "return" || key.name === "enter";
        const completes =
            tuiBindingId("composer", key) === "complete_command";
        if (runs || (completes && rt.commandSuggestionMoved)) {
            const selected = suggestions[rt.commandSuggestionIndex];
            if (selected !== undefined) {
                key.preventDefault();
                key.stopPropagation();
                rt.composer.setComposerText(`/${selected.name}`);
                if (runs) submitPrompt(rt);
                return;
            }
        }
    }

    const composeSuggester = activeComposeSuggester(rt);
    if (
        (key.name === "return" || key.name === "enter")
        && !key.ctrl
        && !key.shift
        && !key.meta
        && composeSuggester !== undefined
    ) {
        key.preventDefault();
        key.stopPropagation();
        rt.dismissedComposeSuggesters.add(
            composeSuggesterDismissalKey(composeSuggester),
        );
        selectAgent(rt, composeSuggester.agent);
        renderCommandSuggestions(rt);
        renderState(rt);
        rt.composer.focus();
        return;
    }

    if (
        key.name === "escape"
        && !key.ctrl
        && !key.shift
        && !key.meta
        && !key.super
        && !key.hyper
        && modeToastTakesEscape(rt.modeToast.visible, anyOverlayOpen(rt))
        && !focusedAgentState(rt).working
        && focusedAgentState(rt).compactingSince === undefined
        && !rt.sessionSwitchPending
    ) {
        key.preventDefault();
        key.stopPropagation();
        hideModeToast(rt);
        renderState(rt);
        return;
    }

    // A running turn keeps Esc for stop; the card closes with Ctrl+X h then.
    if (
        key.name === "escape"
        && !key.ctrl
        && !key.shift
        && !key.meta
        && rt.keysCardOpen
        && !anyOverlayOpen(rt)
        && !focusedAgentState(rt).working
        && focusedAgentState(rt).compactingSince === undefined
    ) {
        key.preventDefault();
        key.stopPropagation();
        rt.keysCardOpen = false;
        renderStatus(rt);
        return;
    }

    if (
        key.name === "escape"
        && !key.ctrl
        && !key.shift
        && !key.meta
        && activeComposeSuggester(rt) !== undefined
    ) {
        key.preventDefault();
        key.stopPropagation();
        const suggester = activeComposeSuggester(rt);
        if (suggester !== undefined) {
            rt.dismissedComposeSuggesters.add(
                composeSuggesterDismissalKey(suggester),
            );
        }
        renderCommandSuggestions(rt);
        renderState(rt);
        rt.composer.focus();
        return;
    }

    // The update waits on running turns, so Esc stops the wait before it stops a turn.
    if (
        key.name === "escape"
        && !key.ctrl
        && !key.shift
        && !key.meta
        && !key.super
        && !key.hyper
        && !anyOverlayOpen(rt)
        && cancelUpdateFromKey(rt)
    ) {
        key.preventDefault();
        key.stopPropagation();
        return;
    }

    if (
        key.name === "escape"
        && !key.ctrl
        && !key.shift
        && !key.meta
        && rt.pendingQuote !== undefined
    ) {
        key.preventDefault();
        key.stopPropagation();
        rt.pendingQuote = undefined;
        renderState(rt);
        rt.composer.focus();
        return;
    }

    if (
        key.name === "escape"
        && !key.ctrl
        && !key.shift
        && !key.meta
        && rt.composer.plainText.length > 0
        // While a turn runs, Esc stops it and the draft stays.
        && !focusedAgentCanAbort(rt)
    ) {
        key.preventDefault();
        key.stopPropagation();
        rt.composer.clearComposer();
        renderCommandSuggestions(rt);
        renderState(rt);
        rt.composer.focus();
        return;
    }

    if (
        key.name === "escape"
        && !key.ctrl
        && !key.shift
        && !key.meta
        && !anyOverlayOpen(rt)
        && !rt.sessionSwitchPending
        && rt.composer.plainText.length === 0
        && rt.pendingImages.length === 0
        && focusedAgentState(rt).queuedPrompts.length > 0
    ) {
        key.preventDefault();
        key.stopPropagation();
        releaseFocusedQueuedPrompts(rt, "one");
        return;
    }

    if (
        key.name === "escape"
        && !key.ctrl
        && !key.shift
        && !key.meta
        && !isHomeClient(rt.client)
        && !anyOverlayOpen(rt)
        && !rt.sessionSwitchPending
        && !focusedAgentCanAbort(rt)
        && focusedAgentState(rt).queuedPrompts.length === 0
    ) {
        key.preventDefault();
        key.stopPropagation();
        const now = performance.now();
        const doubled = previousIdleEscapeAt !== undefined
            && now - previousIdleEscapeAt <= DOUBLE_ESCAPE_REWIND_WINDOW_MS;
        rt.lastIdleEscapeAt = now;
        if (!doubled) return;
        rt.lastIdleEscapeAt = undefined;
        if (rt.sidebar.isFocused() && rt.hostedSidebar.pane !== undefined) {
            showStatusNotice(rt, 
                "Switch to Vera with Ctrl+X O to manage its conversation",
            );
            return;
        }
        applyTimelineTransition(rt, startTuiTimelinePicker(randomUUID()));
        return;
    }

    if (tuiBindingId("composer", key) === "dictate"
        && rt.composer.focused
        && !anyOverlayOpen(rt)
    ) {
        key.preventDefault();
        key.stopPropagation();
        toggleDictation(rt);
        return;
    }

    if (tuiBindingId("composer", key) === "close_session"
        && rt.composer.focused
        && !anyOverlayOpen(rt)
    ) {
        key.preventDefault();
        key.stopPropagation();
        if (rt.rightPane.documentFocused && rt.rightPane.selected?.kind === "document") closeRightPaneTab(rt);
        else requestCloseSession(rt);
        return;
    }

    if (tuiBindingId("composer", key) === "complete_command") {
        const completing = activeCompletion(rt);
        if (completing !== undefined) {
            key.preventDefault();
            key.stopPropagation();
            const highlighted = rt.argumentSuggestions[rt.commandSuggestionIndex];
            if (
                highlighted !== undefined
                && highlighted.toLowerCase()
                    !== completing.prefix.toLowerCase()
            ) {
                rt.composer.setComposerText(
                    tuiWithArgument(rt.composer.plainText, highlighted),
                );
                renderCommandSuggestions(rt);
                return;
            }
            const completed = tuiArgumentCompletion(
                completing.values,
                completing.prefix,
            );
            if (completed !== undefined) {
                rt.composer.setComposerText(
                    tuiWithArgument(rt.composer.plainText, completed),
                );
                renderCommandSuggestions(rt);
            }
            return;
        }
        const completion = availableCommandCompletion(rt, rt.composer.plainText);
        if (completion !== undefined) {
            key.preventDefault();
            key.stopPropagation();
            rt.composer.setComposerText(completion);
            renderCommandSuggestions(rt);
            return;
        }
        if (availableCommandSuggestions(rt, rt.composer.plainText).length > 0) {
            key.preventDefault();
            key.stopPropagation();
            return;
        }
        key.preventDefault();
        key.stopPropagation();
        return;
    }

    if (tuiBindingId("global", key) === "toggle_workspace_sidebar") {
        if (rt.settingsPicker?.kind === "session") {
            key.preventDefault();
            key.stopPropagation();
            rt.settingsPicker = undefined;
            rt.settingsPickerView.surface.visible = false;
            rt.composer.focus();
            renderState(rt);
            focusActiveSurface(rt);
            return;
        }
        if (!anyOverlayOpen(rt)) {
            key.preventDefault();
            key.stopPropagation();
            openResumePicker(rt);
            return;
        }
    }

    if (
        tuiBindingId("global", key) === "restart_host"
        && rt.connectionFailed
        && !anyOverlayOpen(rt)
    ) {
        key.preventDefault();
        key.stopPropagation();
        restartLostHost(rt);
        return;
    }

    if (
        tuiBindingId("global", key) === "workspace_new_session"
        && !anyOverlayOpen(rt)
        && !rt.sessionSwitchPending
    ) {
        key.preventDefault();
        key.stopPropagation();
        requestCreateSession(rt);
        return;
    }

    const liveCycle = tuiBindingId("global", key);
    if (
        (liveCycle === "cycle_live_session_next"
            || liveCycle === "cycle_live_session_prev")
        && !anyOverlayOpen(rt)
    ) {
        key.preventDefault();
        key.stopPropagation();
        cycleLiveSession(rt, liveCycle === "cycle_live_session_next" ? 1 : -1);
        return;
    }

    if (
        tuiBindingId("global", key) === "toggle_thinking"
        && !anyOverlayOpen(rt)
    ) {
        key.preventDefault();
        key.stopPropagation();
        const side = rt.sidebar.isFocused() ? rt.hostedSidebar.pane : undefined;
        const wasFollowing = side === undefined
            ? transcriptFollowsBottom(rt)
            : rt.sidebar.isFollowing();
        if (side === undefined) {
            rt.state = toggleTuiThinking(rt.state);
        } else {
            side.state.state = toggleTuiThinking(side.state.state);
            renderSidebarAgent(rt, side);
        }
        renderState(rt);
        if (wasFollowing) {
            if (side === undefined) {
                clearTranscriptAnchorPadding(rt);
                rt.transcript.scrollTo(rt.transcript.scrollHeight);
            } else {
                rt.sidebar.scrollToBottom();
            }
        }
        return;
    }

    if (
        tuiBindingId("global", key) === "dials.open"
        && !anyOverlayOpen(rt)
    ) {
        key.preventDefault();
        key.stopPropagation();
        openDials(rt);
        return;
    }

    if (
        tuiBindingId("global", key) === "search_conversation"
        && !anyOverlayOpen(rt)
    ) {
        key.preventDefault();
        key.stopPropagation();
        openSearchOverlay(rt, "conversation");
        return;
    }

    if (
        tuiBindingId("global", key) === "search_sessions"
        && !anyOverlayOpen(rt)
    ) {
        key.preventDefault();
        key.stopPropagation();
        openSearchOverlay(rt, "workspace");
        return;
    }

    if (
        tuiBindingId("global", key) === "open_model_picker"
        && !anyOverlayOpen(rt)
    ) {
        key.preventDefault();
        key.stopPropagation();
        openModelSwitcher(rt);
        return;
    }

    if (
        tuiBindingId("global", key) === "jump.open"
        && !anyOverlayOpen(rt)
    ) {
        key.preventDefault();
        key.stopPropagation();
        openJumpMenuOverlay(rt);
        return;
    }

    if (
        tuiBindingId("conversation", key) === "toggle_tool_details"
        && !anyOverlayOpen(rt)
    ) {
        key.preventDefault();
        key.stopPropagation();
        const side = rt.sidebar.isFocused() ? rt.hostedSidebar.pane : undefined;
        const wasFollowing = side === undefined
            ? transcriptFollowsBottom(rt)
            : rt.sidebar.isFollowing();
        if (side === undefined) {
            rt.state = toggleTuiToolDetails(rt.state);
        } else {
            side.state.state = toggleTuiToolDetails(side.state.state);
            renderSidebarAgent(rt, side);
        }
        renderState(rt);
        if (wasFollowing) {
            if (side === undefined) {
                clearTranscriptAnchorPadding(rt);
                rt.transcript.scrollTo(rt.transcript.scrollHeight);
            } else {
                rt.sidebar.scrollToBottom();
            }
        } else {
            const activeState = side?.state.state ?? rt.state;
            const lastToolGroup = activeState.entries.findLastIndex((entry) =>
                entry.kind === "tool_header"
                && entry.detailLines !== undefined
            );
            if (side === undefined && lastToolGroup >= 0) {
                rt.transcript.scrollChildIntoView(`entry-${lastToolGroup}`);
            }
        }
        return;
    }

    // The start screen has no transcript to scroll; Ctrl+U there edits the composer.
    const scrollBinding = anyOverlayOpen(rt) || isHomeClient(rt.client)
        ? undefined
        : tuiBindingId("conversation", key);
    if (applyTranscriptScroll(rt, scrollBinding)) {
        key.preventDefault();
        key.stopPropagation();
        return;
    }

    // Scope matters: an overlay can own the same chord without taking it
    // from the conversation. The first row in the table is not the winner.
    const extensionBindingId = anyOverlayOpen(rt)
        ? undefined
        : tuiBindingId("conversation", key);
    const bound = extensionBindingId === undefined
        ? undefined
        : activeTuiKeymap().find((binding) => binding.id === extensionBindingId);
    // Built-in rows that an extension owns keep their table id and put the
    // extension's id in extensionId. A chord the extension registered itself
    // uses the same id in both places.
    const registryId = bound?.extensionId ?? bound?.id;
    const extensionBinding = registryId === undefined
        ? undefined
        : rt.clientExtensionRegistry?.keybindings().find((binding) =>
            binding.id === registryId
        );
    if (extensionBinding !== undefined) {
        key.preventDefault();
        key.stopPropagation();
        const invocation = captureExtensionInvocation(rt);
        void rt.extensionAgentTarget.run(invocation, () =>
            rt.clientExtensionRegistry!.invokeKeybinding(
                extensionBinding.id,
                rt.client.workspace ?? process.cwd(),
            )
        ).catch((error) => {
            if (conversationChanged(rt, invocation)) return;
            rt.state = appendTuiNotice(
                rt.state,
                error instanceof Error ? error.message : String(error),
            );
            renderState(rt);
        });
        return;
    }

    const action = tuiInterruptAction(
        key,
        focusedAgentState(rt).working,
        focusedAbortRequested(rt),
        focusedAgentState(rt).compactingSince !== undefined,
    );
    if (action === "pass") {
        return;
    }

    key.preventDefault();
    key.stopPropagation();

    if (action === "quit") {
        rt.renderer.destroy();
        return;
    }
    if (action === "abort") {
        abortFocusedAgent(rt);
        renderStatus(rt);
    }
}
