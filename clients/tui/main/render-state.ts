import { withImportRows } from "../import-rows.ts";
import { updateFooterEditorView } from "../main/footer-editor-ops.ts";
import { isConfigurationRequiredUiRequestUpdate, isToolApprovalUiRequestUpdate, isUserQuestionUiRequestUpdate } from "../../../src/engine/protocol.ts";
import { COMPOSER_PLACEHOLDER } from "../composer.ts";
import { isHomeClient } from "../home-client.ts";
import { isJsonlViewClient, isWorkerFreeClient } from "../jsonl-view-client.ts";
import { activityFrame, applyWorkspaceRail, dialogAdmission, liveVerificationConsole, renderCommandSuggestions, renderHeldAddress, renderPendingQuote, renderStatus } from "../main.ts";
import { focusedAgentState, focusedUiRequest } from "../main/agents-dials.ts";
import { stopWaitCardUpdate } from "../stop-wait.ts";
import { markSearchLanding } from "../main/chrome.ts";
import { maybeRequestEarlierHistory } from "../main/history-paging.ts";
import { modelBrowseTip } from "../model-browse.ts";
import { renderDiagnostics } from "../main/diagnostics-ops.ts";
import { clearTranscriptAnchorPadding, destroyTranscriptEntryNode, ensureTranscriptLayout, renderTranscriptEntries, setTranscriptWindowAround, shiftTranscriptEntrySlots, shiftTranscriptWindowForPrepend, takeTip, transcriptFollowsBottom, transcriptNodeTop } from "../main/transcript-nodes.ts";
import { searchOverlayViewState } from "../search-overlay.ts";
import { updateLinesViewIfChanged } from "../lines-view.ts";
import { TUI_ACCENT, TUI_MUTED, renderTuiQueuedPrompt, transcriptMessageId, type TuiTranscriptEntry } from "../state.ts";
import { resumeTuiTranscriptFollow } from "../transcript-scroll.ts";
import { setTextContent } from "../text-content.ts";
import { tuiTranscriptReusablePrefix, tuiTranscriptReusableTail } from "../transcript-window.ts";
import { transcriptEntryHasId } from "../transcript-entry-id.ts";
import { workTabViewState } from "../work-tab.ts";
import { workspaceSidebarViewState } from "../workspace-sidebar.ts";
import { closeImageViewerIfSessionChanged, raiseImageViewer } from "./image-viewer.ts";
import { syncComposerImages } from "./images.ts";
import type { TuiRuntime } from "./runtime.ts";
import { StyledText, fg, type BoxRenderable, type MarkdownRenderable, type TextRenderable } from "@opentui/core";

export function renderState(rt: TuiRuntime): void {
    if (rt.shuttingDown) {
        return;
    }
    const uiRequest = focusedUiRequest(rt)
        ?? stopWaitCardUpdate(rt.stopWait, rt.stopWaitCard);
    const configurationRequired = uiRequest !== undefined
        && isConfigurationRequiredUiRequestUpdate(uiRequest);
    rt.experimentalTuiHost.render();
    closeImageViewerIfSessionChanged(rt);
    syncComposerImages(rt);

    rt.placeholder.visible = rt.state.entries.length === 0
        && !isHomeClient(rt.client);
    if (rt.tipsEnabled && rt.workingLastRender && !rt.state.working) {
        rt.composerTip = takeTip(rt, false);
    }
    rt.workingLastRender = rt.state.working;
    setTextContent(rt.composerTipText, rt.composerTip === undefined
        ? new StyledText([])
        : new StyledText([
            fg(TUI_ACCENT)(
                `${" ".repeat(Math.max(0, rt.appearance.composerTipIndent - rt.composerContentIndent))}Tip `,
            ),
            fg(TUI_MUTED)(rt.composerTip),
        ]));
    rt.composerTipText.visible = rt.composerTip !== undefined
        && !anyOverlayOpen(rt);
    renderHeldAddress(rt);
    rt.composer.placeholder = rt.extensionAddressee === undefined
        ? rt.sidebar.isFocused() && rt.hostedSidebar.mention !== undefined
            ? rt.hostedSidebar.mention === rt.hostedSidebar.pane?.agentId
                ? "Ask a follow-up question…"
                : `Message ${rt.hostedSidebar.mention}\u2026`
            : COMPOSER_PLACEHOLDER
        : `Message ${rt.extensionAddressee}\u2026`;
    renderPendingQuote(rt);
    const focusedState = focusedAgentState(rt);
    const queuedPrompt = renderTuiQueuedPrompt(focusedState);
    setTextContent(rt.queuedPromptText, queuedPrompt.length === 0
        ? ""
        : `${" ".repeat(rt.appearance.composerMarginHorizontal)}${queuedPrompt}`);
    rt.queuedPromptText.visible = focusedState.queuedPrompts.length > 0;
    rt.approvalView.box.visible = rt.sessionCloseConfirm === undefined
        && uiRequest?.request.type === "tool_approval";
    rt.questionView.box.visible = (rt.sessionCloseConfirm === undefined
        || rt.reconnectBootQuestion !== undefined)
        && uiRequest?.request.type === "user_question";
    rt.statusBand.visible = !(rt.approvalView.box.visible
        || rt.questionView.box.visible
        || (rt.sidebar.isShown() && rt.sidebar.layout() === "sidebar"));
    rt.timelinePickerView.box.visible = uiRequest === undefined
        && rt.timelinePicker !== undefined;
    rt.requestOptionsEditorView.surface.visible = uiRequest === undefined
        && rt.timelinePicker === undefined
        && !rt.confirmingFullAccess
        && rt.sessionTrashCandidate === undefined && !rt.sessionCloseConfirm
        && rt.providerForgetCandidate === undefined
        && rt.requestOptionsEditor !== undefined;
    rt.providerFormView.surface.visible = uiRequest === undefined
        && rt.timelinePicker === undefined
        && !rt.confirmingFullAccess
        && rt.sessionTrashCandidate === undefined && !rt.sessionCloseConfirm
        && rt.providerForgetCandidate === undefined
        && rt.requestOptionsEditor === undefined
        && rt.providerForm !== undefined;
    rt.namePromptView.surface.visible = uiRequest === undefined
        && rt.timelinePicker === undefined
        && !rt.confirmingFullAccess
        && rt.sessionTrashCandidate === undefined && !rt.sessionCloseConfirm
        && rt.providerForgetCandidate === undefined
        && rt.requestOptionsEditor === undefined
        && rt.providerForm === undefined
        && rt.namePrompt !== undefined;
    rt.secretPromptView.box.visible = uiRequest === undefined
        && rt.timelinePicker === undefined
        && !rt.confirmingFullAccess
        && rt.sessionTrashCandidate === undefined && !rt.sessionCloseConfirm
        && rt.providerForgetCandidate === undefined
        && rt.namePrompt === undefined
        && rt.requestOptionsEditor === undefined
        && rt.providerForm === undefined
        && rt.secretPrompt !== undefined;
    rt.settingsPickerView.surface.visible = rt.sessionCloseConfirm !== undefined
        ? rt.timelinePicker === undefined && rt.reconnectBootQuestion === undefined
        : (uiRequest === undefined || configurationRequired)
        && rt.timelinePicker === undefined
        && !rt.confirmingFullAccess
        && rt.sessionTrashCandidate === undefined && !rt.sessionCloseConfirm
        && rt.providerForgetCandidate === undefined
        && rt.overridesConfirm === undefined
        && rt.secretPrompt === undefined
        && rt.namePrompt === undefined
        && rt.requestOptionsEditor === undefined
        && rt.providerForm === undefined
        && rt.modelSwitcher === undefined
        && rt.settingsPicker !== undefined;
    rt.preferencesListView.surface.visible = uiRequest === undefined
        && rt.timelinePicker === undefined
        && !rt.confirmingFullAccess
        && rt.sessionTrashCandidate === undefined && !rt.sessionCloseConfirm
        && rt.providerForgetCandidate === undefined
        && rt.settingsPicker === undefined
        && rt.modelSwitcher === undefined
        && rt.preferencesList !== undefined;
    rt.footerEditorView.surface.visible = uiRequest === undefined
        && rt.timelinePicker === undefined
        && !rt.confirmingFullAccess
        && rt.sessionTrashCandidate === undefined && !rt.sessionCloseConfirm
        && rt.providerForgetCandidate === undefined
        && rt.settingsPicker === undefined
        && rt.modelSwitcher === undefined
        && rt.footerEditor !== undefined;
    rt.standingNudgesView.surface.visible = uiRequest === undefined
        && rt.timelinePicker === undefined
        && !rt.confirmingFullAccess
        && rt.sessionTrashCandidate === undefined && !rt.sessionCloseConfirm
        && rt.providerForgetCandidate === undefined
        && rt.settingsPicker === undefined
        && rt.modelSwitcher === undefined
        && rt.preferencesList === undefined
        && rt.standingNudges !== undefined;
    rt.extensionsListView.box.visible = uiRequest === undefined
        && rt.timelinePicker === undefined
        && !rt.confirmingFullAccess
        && rt.sessionTrashCandidate === undefined && !rt.sessionCloseConfirm
        && rt.providerForgetCandidate === undefined
        && rt.settingsPicker === undefined
        && rt.modelSwitcher === undefined
        && rt.preferencesList === undefined
        && rt.standingNudges === undefined
        && rt.extensionsList !== undefined;
    rt.commandPaletteView.surface.visible = uiRequest === undefined
        && rt.timelinePicker === undefined
        && !rt.confirmingFullAccess
        && rt.sessionTrashCandidate === undefined && !rt.sessionCloseConfirm
        && rt.providerForgetCandidate === undefined
        && rt.settingsPicker === undefined
        && rt.modelSwitcher === undefined
        && rt.secretPrompt === undefined
        && rt.preferencesList === undefined
        && rt.standingNudges === undefined
        && rt.extensionsList === undefined
        && rt.commandPalette !== undefined;
    rt.modelSwitcherView.surface.visible = uiRequest === undefined
        && rt.timelinePicker === undefined
        && !rt.confirmingFullAccess
        && rt.sessionTrashCandidate === undefined && !rt.sessionCloseConfirm
        && rt.providerForgetCandidate === undefined
        && rt.secretPrompt === undefined
        && rt.preferencesList === undefined
        && rt.standingNudges === undefined
        && rt.extensionsList === undefined
        && rt.commandPalette === undefined
        && rt.modelSwitcher !== undefined;
    rt.workTabView.surface.visible = uiRequest === undefined
        && rt.timelinePicker === undefined
        && !rt.confirmingFullAccess
        && rt.sessionTrashCandidate === undefined && !rt.sessionCloseConfirm
        && rt.settingsPicker === undefined
        && rt.modelSwitcher === undefined
        && rt.standingNudges === undefined
        && rt.extensionsList === undefined
        && rt.commandPalette === undefined
        && rt.workTab !== undefined;
    applyWorkspaceRail(rt);
    const sessionRequestVisible = rt.approvalView.box.visible
        || rt.questionView.box.visible;
    const workspaceSidebarAllowed = uiRequest === undefined
        || (sessionRequestVisible && rt.workspaceRail !== undefined);
    rt.workspaceSidebarView.surface.visible = workspaceSidebarAllowed
        && rt.timelinePicker === undefined
        && !rt.confirmingFullAccess
        && rt.sessionTrashCandidate === undefined && !rt.sessionCloseConfirm
        && rt.settingsPicker === undefined
        && rt.modelSwitcher === undefined
        && rt.standingNudges === undefined
        && rt.extensionsList === undefined
        && rt.commandPalette === undefined
        && rt.workTab === undefined
        && rt.workspaceSidebar !== undefined
        && rt.workspaceRail !== undefined;
    rt.searchOverlayView.surface.visible = uiRequest === undefined
        && rt.timelinePicker === undefined
        && !rt.confirmingFullAccess
        && rt.sessionTrashCandidate === undefined && !rt.sessionCloseConfirm
        && rt.settingsPicker === undefined
        && rt.modelSwitcher === undefined
        && rt.standingNudges === undefined
        && rt.extensionsList === undefined
        && rt.commandPalette === undefined
        && rt.workTab === undefined
        && rt.searchOverlay !== undefined;
    rt.helpView.box.visible = uiRequest === undefined
        && rt.timelinePicker === undefined
        && !rt.confirmingFullAccess
        && rt.sessionTrashCandidate === undefined && !rt.sessionCloseConfirm
        && rt.providerForgetCandidate === undefined
        && rt.settingsPicker === undefined
        && rt.modelSwitcher === undefined
        && rt.extensionsList === undefined
        && rt.commandPalette === undefined
        && rt.workTab === undefined
        && rt.searchOverlay === undefined
        && rt.help !== undefined;
    rt.doctorDialogView.box.visible = uiRequest === undefined
        && rt.timelinePicker === undefined
        && !rt.confirmingFullAccess
        && rt.sessionTrashCandidate === undefined && !rt.sessionCloseConfirm
        && rt.providerForgetCandidate === undefined
        && rt.settingsPicker === undefined
        && rt.modelSwitcher === undefined
        && rt.extensionsList === undefined
        && rt.commandPalette === undefined
        && rt.help === undefined
        && rt.diagnosticsDialog === undefined
        && rt.extensionsDialog === undefined
        && rt.documentDialog === undefined
        && rt.doctorDialog !== undefined;
    rt.diagnosticsDialogView.box.visible = uiRequest === undefined
        && rt.timelinePicker === undefined
        && !rt.confirmingFullAccess
        && rt.sessionTrashCandidate === undefined && !rt.sessionCloseConfirm
        && rt.providerForgetCandidate === undefined
        && rt.settingsPicker === undefined
        && rt.modelSwitcher === undefined
        && rt.extensionsList === undefined
        && rt.commandPalette === undefined
        && rt.help === undefined
        && rt.doctorDialog === undefined
        && rt.extensionsDialog === undefined
        && rt.documentDialog === undefined
        && rt.diagnosticsDialog !== undefined;
    rt.extensionsDialogView.box.visible = uiRequest === undefined
        && rt.timelinePicker === undefined
        && !rt.confirmingFullAccess
        && rt.sessionTrashCandidate === undefined && !rt.sessionCloseConfirm
        && rt.providerForgetCandidate === undefined
        && rt.settingsPicker === undefined
        && rt.modelSwitcher === undefined
        && rt.extensionsList === undefined
        && rt.commandPalette === undefined
        && rt.help === undefined
        && rt.doctorDialog === undefined
        && rt.diagnosticsDialog === undefined
        && rt.documentDialog === undefined
        && rt.extensionsDialog !== undefined;
    rt.documentDialogView.box.visible = uiRequest === undefined
        && rt.timelinePicker === undefined
        && !rt.confirmingFullAccess
        && rt.sessionTrashCandidate === undefined && !rt.sessionCloseConfirm
        && rt.providerForgetCandidate === undefined
        && rt.settingsPicker === undefined
        && rt.modelSwitcher === undefined
        && rt.extensionsList === undefined
        && rt.commandPalette === undefined
        && rt.help === undefined
        && rt.doctorDialog === undefined
        && rt.diagnosticsDialog === undefined
        && rt.extensionsDialog === undefined
        && rt.documentDialog !== undefined;
    rt.animationsPreviewView.surface.visible = uiRequest === undefined
        && rt.timelinePicker === undefined
        && !rt.confirmingFullAccess
        && rt.sessionTrashCandidate === undefined && !rt.sessionCloseConfirm
        && rt.providerForgetCandidate === undefined
        && rt.settingsPicker === undefined
        && rt.modelSwitcher === undefined
        && rt.extensionsList === undefined
        && rt.commandPalette === undefined
        && rt.help === undefined
        && rt.doctorDialog === undefined
        && rt.diagnosticsDialog === undefined
        && rt.extensionsDialog === undefined
        && rt.documentDialog === undefined
        && rt.animationsPreviewOpen;
    rt.permissionsConfirmView.box.visible = uiRequest === undefined
        && rt.timelinePicker === undefined
        && rt.sessionTrashCandidate === undefined && !rt.sessionCloseConfirm
        && rt.providerForgetCandidate === undefined
        && rt.confirmingFullAccess;
    rt.admissionDialogView.surface.visible = uiRequest === undefined
        && rt.timelinePicker === undefined
        && rt.sessionTrashCandidate === undefined && !rt.sessionCloseConfirm
        && rt.providerForgetCandidate === undefined
        && !rt.confirmingFullAccess
        && rt.admissionDialog !== undefined;
    rt.sessionTrashConfirmView.surface.visible = uiRequest === undefined
        && rt.timelinePicker === undefined
        && rt.sessionTrashCandidate !== undefined
        && !rt.sessionCloseConfirm;
    rt.providerForgetConfirmView.surface.visible = uiRequest === undefined
        && rt.timelinePicker === undefined
        && rt.sessionTrashCandidate === undefined && !rt.sessionCloseConfirm
        && rt.providerForgetCandidate !== undefined;
    rt.overridesResetConfirmView.surface.visible = uiRequest === undefined
        && rt.timelinePicker === undefined
        && rt.sessionTrashCandidate === undefined && !rt.sessionCloseConfirm
        && rt.providerForgetCandidate === undefined
        && rt.overridesConfirm !== undefined;
    const overlayVisible = rt.dialStrip !== undefined
        || rt.jumpMenuBox.visible
        || rt.approvalView.box.visible
        || rt.questionView.box.visible
        || rt.timelinePickerView.box.visible
        || rt.settingsPickerView.surface.visible
        || rt.preferencesListView.surface.visible
        || rt.footerEditorView.surface.visible
        || rt.standingNudgesView.surface.visible
        || rt.extensionsListView.box.visible
        || rt.commandPaletteView.surface.visible
        || rt.modelSwitcherView.surface.visible
        || rt.workTabView.surface.visible
        || (rt.workspaceSidebarView.surface.visible && rt.workspaceRail === undefined)
        || rt.searchOverlayView.surface.visible
        || rt.helpView.box.visible
        || rt.doctorDialogView.box.visible
        || rt.diagnosticsDialogView.box.visible
        || rt.extensionsDialogView.box.visible
        || rt.documentDialogView.box.visible
        || rt.animationsPreviewView.surface.visible
        || rt.permissionsConfirmView.box.visible
        || rt.admissionDialogView.surface.visible
        || rt.sessionTrashConfirmView.surface.visible
        || rt.providerForgetConfirmView.surface.visible
        || rt.overridesResetConfirmView.surface.visible
        || rt.namePromptView.surface.visible
        || rt.providerFormView.surface.visible
        || rt.requestOptionsEditorView.surface.visible
        || rt.secretPromptView.box.visible
        || rt.experimentalTuiHost.hasModal();
    rt.overlayScrim.visible = overlayVisible;
    if (overlayVisible) raiseImageViewer(rt);
    const requestUsesRail = sessionRequestVisible
        && rt.workspaceSidebarView.surface.visible;
    const requestRailColumns = requestUsesRail
        ? rt.workspaceSidebarView.railColumns() ?? 0
        : 0;
    rt.overlayScrim.left = requestRailColumns;
    rt.overlayScrim.width = Math.max(1, rt.renderer.width - requestRailColumns);
    rt.composerBox.visible = uiRequest === undefined
        && (!isWorkerFreeClient(rt.client) || rt.jsonlCommandMode || rt.homeCommandMode);
    rt.resumeOverlay.surface.visible = uiRequest === undefined
        && isJsonlViewClient(rt.client)
        && !rt.jsonlCommandMode;
    rt.homeView.surface.visible = isHomeClient(rt.client) && !rt.homeCommandMode
        && rt.onboardingWizard === undefined && !overlayVisible;
    rt.onboardingWizardView.surface.visible = rt.onboardingWizard !== undefined
        && rt.reconnectBootQuestion === undefined;
    renderCommandSuggestions(rt);
    if (
        uiRequest !== undefined
        && isToolApprovalUiRequestUpdate(uiRequest)
    ) {
        rt.approvalView.update(uiRequest, {
            ...(focusedState.permissionInspection?.selected.name === undefined
                ? {}
                : { mode: focusedState.permissionInspection.selected.name }),
            ...(focusedState.permissionInspection?.availableModes === undefined
                ? {}
                : { modes: focusedState.permissionInspection.availableModes }),
        });
    }
    if (
        uiRequest !== undefined
        && isUserQuestionUiRequestUpdate(uiRequest)
    ) {
        rt.questionView.update(uiRequest);
    }
    rt.approvalView.box.left = requestRailColumns;
    rt.questionView.box.left = requestRailColumns;
    if (rt.timelinePicker !== undefined) {
        rt.timelinePickerView.update(rt.timelinePicker);
    }
    const browsing = rt.settingsPicker?.kind === "model"
        && rt.settingsPicker.modelBrowse === "browse";
    if (rt.settingsPicker === undefined) {
        rt.pickerTipKind = undefined;
        rt.switchTipShown = false;
        rt.settingsPickerView.tip = undefined;
        rt.settingsPickerView.verification = undefined;
        rt.verificationConsole = undefined;
    } else if (browsing) {
        if (!rt.switchTipShown) {
            rt.switchTipShown = true;
            rt.switchTipTurn += 1;
        }
        rt.pickerTipKind = rt.settingsPicker.kind;
        rt.settingsPickerView.tip = rt.tipsEnabled
            ? { tone: "tip", text: modelBrowseTip(rt.switchTipTurn) }
            : undefined;
    } else if (rt.tipsEnabled && rt.pickerTipKind !== rt.settingsPicker.kind) {
        rt.pickerTipKind = rt.settingsPicker.kind;
        rt.settingsPickerView.tip = takeTip(rt, rt.settingsPicker.kind === "model");
    }
    if (rt.sessionCloseConfirm !== undefined) {
        rt.settingsPickerView.verification = undefined;
        rt.settingsPickerView.update(rt.sessionCloseConfirm);
    } else if (rt.settingsPicker !== undefined) {
        rt.settingsPickerView.verification = rt.settingsPicker.kind === "model"
            ? liveVerificationConsole(rt)
            : undefined;
        rt.settingsPickerView.update(rt.settingsPicker);
    }
    if (rt.secretPrompt !== undefined) {
        rt.secretPromptView.update(rt.secretPrompt);
    }
    if (rt.namePrompt !== undefined) {
        rt.namePromptView.update(rt.namePrompt);
    }
    if (rt.providerForm !== undefined) {
        rt.providerFormView.update(rt.providerForm);
    }
    if (rt.requestOptionsEditor !== undefined) {
        rt.requestOptionsEditorView.update(rt.requestOptionsEditor);
    }
    if (rt.preferencesList !== undefined) {
        rt.preferencesListView.update(rt.preferencesList);
    }
    updateFooterEditorView(rt);
    if (rt.standingNudges !== undefined) {
        rt.standingNudgesView.update(rt.standingNudges);
    }
    if (rt.extensionsList !== undefined) {
        rt.extensionsListView.update(rt.extensionsList);
    }
    if (rt.commandPalette !== undefined) {
        rt.commandPaletteView.update(rt.commandPalette);
    }
    if (rt.modelSwitcher !== undefined) {
        rt.modelSwitcherView.update(rt.modelSwitcher);
    }
    if (rt.workTab !== undefined) {
        rt.workTabView.update(
            workTabViewState(rt.workTab, rt.workTabView.contentWidth()),
        );
    }
    drawWorkspaceSidebar(rt);
    if (rt.searchOverlay !== undefined) {
        rt.searchOverlayView.update(searchOverlayViewState(
            rt.searchOverlay,
            rt.searchOverlayView.contentWidth(),
        ));
    }
    if (rt.help !== undefined) {
        rt.helpView.update(rt.help);
    }
    if (rt.doctorDialog !== undefined) {
        rt.doctorDialogView.update(rt.doctorDialog);
    }
    if (rt.diagnosticsDialog !== undefined) {
        if (rt.diagnosticsDialogView.contentWidth() !== rt.diagnosticsReportWidth) {
            rt.diagnosticsDialog = {
                ...rt.diagnosticsDialog,
                text: renderDiagnostics(rt),
            };
        }
        rt.diagnosticsDialogView.update({
            ...rt.diagnosticsDialog,
            menu: rt.diagnosticsMenu,
        });
    }
    if (rt.extensionsDialog !== undefined) {
        rt.extensionsDialogView.update(rt.extensionsDialog);
    }
    if (rt.documentDialog !== undefined) {
        const text = rt.documentDialog.renderMarkdown?.(
            rt.documentDialogView.contentWidth(),
        ) ?? rt.documentDialog.text;
        if (text !== rt.documentDialog.text) {
            rt.documentDialog = { ...rt.documentDialog, text };
        }
        rt.documentDialogView.update(rt.documentDialog);
    }
    if (rt.sessionTrashCandidate !== undefined) {
        rt.sessionTrashConfirmView.update(rt.sessionTrashCandidate.label);
    }
    if (rt.providerForgetCandidate !== undefined) {
        rt.providerForgetConfirmView.update(rt.providerForgetCandidate.label, (rt.state.modelSettings?.pooled ?? []).filter((row) => row.provider === rt.providerForgetCandidate?.providerId).length);
    }
    if (rt.overridesConfirm !== undefined) {
        rt.overridesResetConfirmView.update(rt.overridesConfirm);
    }
    if (rt.admissionDialog !== undefined) {
        rt.admissionDialogView.update(rt.admissionDialog, dialogAdmission(rt));
    }

    const imported = rt.importedSession?.agentId === rt.client.agentId
        ? rt.importedSession?.facts
        : undefined;
    const entries = withImportRows(rt.state.entries, imported);
    if (entries !== rt.state.entries) rt.state = { ...rt.state, entries };
    renderTranscriptEntries(rt, rt.state.entries);
    applyPendingHistoryAnchor(rt);

    showSearchTarget(rt);
    renderStatus(rt);
}

export function applyPendingHistoryAnchor(rt: TuiRuntime): void {
    const anchor = rt.historyPaging.anchor;
    if (anchor === undefined || anchor.placed === true) return;
    const index = rt.state.entries.findIndex((entry) =>
        entry.kind !== "diff" && entry.entryId === anchor.entryId
    );
    if (index === -1) {
        rt.historyPaging.anchor = undefined;
        return;
    }
    // A page load reseeds the transcript, which schedules a scroll restore.
    // The entry-id anchor replaces that restore for this frame.
    rt.pendingTranscriptScrollRestore = undefined;
    // The window reaches above the anchor, so the rows the view shows above it
    // are materialized in this frame.
    setTranscriptWindowAround(rt, rt.state.entries, index);
    // The anchor's box top is read from the fresh layout, which includes its own margin.
    ensureTranscriptLayout(rt);
    const node = rt.entryNodes[index];
    if (node === undefined || !node.visible) {
        // The entry was folded after capture, so its layout top is not a position.
        rt.historyPaging.anchor = undefined;
        return;
    }
    rt.transcript.scrollTo(transcriptNodeTop(rt, node) - anchor.offset);
    anchor.placed = true;
}

export function showSearchTarget(rt: TuiRuntime): void {
    const target = rt.pendingSearchTarget;
    if (target === undefined || rt.client.agentId !== target.sessionId) {
        return;
    }
    let index = target.exactEntryId === undefined ? -1 : rt.state.entries.findIndex((entry) =>
        transcriptEntryHasId(entry, target.exactEntryId!)
    );
    if (index === -1 && target.exactEntryId !== undefined
        && rt.state.historyWindow?.entries.some((entry) => entry.id === target.exactEntryId) !== true) {
        rt.pendingSearchTarget = undefined;
        target.onRevealed?.(false);
        return;
    }
    if (index === -1) {
        index = rt.state.entries.findIndex((entry) => transcriptMessageId(entry.entryId) === target.entryId);
    }
    const selected = rt.state.entries[index];
    let hiddenTool = false;
    if (target.onRevealed !== undefined && selected?.kind === "tool" && selected.hidden === true) {
        hiddenTool = true;
        index = rt.state.entries.findLastIndex((entry, candidate) => candidate < index && entry.kind === "tool_header");
    }
    if (index === -1) {
        if (target.onRevealed !== undefined) {
            rt.pendingSearchTarget = undefined;
            target.onRevealed(false);
            return;
        }
        if (rt.state.earlierHistory === "too_large") {
            rt.pendingSearchTarget = undefined;
            return;
        }
        if (rt.state.historyWindow?.hasEarlier === true) {
            maybeRequestEarlierHistory(rt, { force: true });
            return;
        }
        if (rt.state.entries.length > 0) rt.pendingSearchTarget = undefined;
        return;
    }
    const node = rt.entryNodes[index];
    if (node === undefined) {
        setTranscriptWindowAround(rt, rt.state.entries, index);
        return;
    }
    if (rt.measuredEntryRows[index] === undefined) return;
    rt.pendingSearchTarget = undefined;
    rt.searchLanding = hiddenTool ? undefined : {
        sessionId: target.sessionId,
        entryId: target.entryId,
        ...(target.exactEntryId === undefined ? {} : { exactEntryId: target.exactEntryId }),
    };
    const landed = rt.state.entries[index];
    if (landed !== undefined && !hiddenTool) markSearchLanding(rt, landed, node);
    rt.transcriptResizeAnchor = undefined;
    rt.transcript.scrollTo(
        rt.transcript.scrollTop + node.screenY - rt.transcript.viewport.screenY,
    );
    target.onRevealed?.(true);
}

export function drawWorkspaceSidebar(rt: TuiRuntime): void {
    if (rt.workspaceSidebar === undefined) {
        rt.workspaceSidebarDrawn = undefined;
        return;
    }
    const next = workspaceSidebarViewState(
        rt.workspaceSidebar,
        rt.renderer.width,
        new Date(),
        rt.workspaceRail,
        activityFrame(rt),
        rt.clientExtensionRegistry?.renderSidebarSummary({ usage: rt.state.sessionUsage, extensionState: rt.state.extensionState }),
    );
    // Rail width and theme colors are drawn but not carried in the view state.
    const drawn = JSON.stringify({ rail: rt.workspaceRail, theme: rt.theme, next });
    if (drawn === rt.workspaceSidebarDrawn) return;
    rt.workspaceSidebarDrawn = drawn;
    rt.workspaceSidebarView.update(next);
}

export function refreshTimedSurfaces(rt: TuiRuntime): void {
    if (rt.resumeOverlay.surface.visible) {
        rt.resumeOverlay.blink(Date.now());
    }
    if (rt.workTab !== undefined) {
        updateLinesViewIfChanged(
            rt.workTabView,
            workTabViewState(rt.workTab, rt.workTabView.contentWidth()),
        );
    }
    applyWorkspaceRail(rt);
    drawWorkspaceSidebar(rt);
    if (rt.searchOverlay !== undefined) {
        updateLinesViewIfChanged(rt.searchOverlayView, searchOverlayViewState(
            rt.searchOverlay,
            rt.searchOverlayView.contentWidth(),
        ));
    }
}

export function anyOverlayOpen(rt: TuiRuntime): boolean {
    return rt.onboardingWizard !== undefined
        || rt.dialStrip !== undefined
        || rt.experimentalTuiHost.hasModal()
        || focusedUiRequest(rt) !== undefined
        || rt.timelinePicker !== undefined
        || rt.secretPrompt !== undefined
        || rt.namePrompt !== undefined
        || rt.providerForm !== undefined
        || rt.requestOptionsEditor !== undefined
        || rt.settingsPicker !== undefined
        || rt.preferencesList !== undefined
        || rt.footerEditor !== undefined
        || rt.standingNudges !== undefined
        || rt.extensionsList !== undefined
        || rt.commandPalette !== undefined
        || rt.modelSwitcher !== undefined
        || rt.workTab !== undefined
        || rt.searchOverlay !== undefined
        || rt.help !== undefined
        || rt.doctorDialog !== undefined
        || rt.diagnosticsDialog !== undefined
        || rt.extensionsDialog !== undefined
        || rt.documentDialog !== undefined
        || rt.confirmingFullAccess
        || rt.admissionDialog !== undefined
        || rt.sessionTrashCandidate !== undefined
        || rt.sessionCloseConfirm !== undefined
        || rt.providerForgetCandidate !== undefined
        || rt.jumpMenu !== undefined;
}

export function reseedTranscriptNodes(rt: TuiRuntime, 
    entries: readonly TuiTranscriptEntry[],
): void {
    const previous: (TuiTranscriptEntry | undefined)[] = [];
    for (
        let index = rt.materializedEntryStart;
        index < rt.materializedEntryEnd;
        index += 1
    ) {
        const node = rt.entryNodes[index];
        previous[index] = node === undefined
            ? undefined
            : rt.entryNodeSources.get(node);
    }
    const reusable = {
        previous,
        next: entries,
        previousStart: rt.materializedEntryStart,
        previousEnd: rt.materializedEntryEnd,
    };
    const kept = tuiTranscriptReusableTail(reusable);
    if (kept === 0) {
        const prefix = tuiTranscriptReusablePrefix(reusable);
        if (prefix === 0) {
            clearTranscriptNodes(rt);
            return;
        }
        const keepTo = rt.materializedEntryStart + prefix;
        for (let index = keepTo; index < rt.materializedEntryEnd; index += 1) {
            destroyTranscriptEntryNode(rt, index);
        }
        rt.materializedEntryEnd = keepTo;
    } else {
        const oldEnd = rt.materializedEntryEnd;
        const newEnd = entries.length;
        const dropTo = oldEnd - kept;
        for (let index = rt.materializedEntryStart; index < dropTo; index += 1) {
            destroyTranscriptEntryNode(rt, index);
        }
        shiftTranscriptEntrySlots(rt, dropTo, oldEnd, newEnd - oldEnd);
        rt.materializedEntryStart = newEnd - kept;
        rt.materializedEntryEnd = newEnd;
    }
    rt.pendingTranscriptScrollAnchor = undefined;
    rt.pendingTranscriptScrollRestore = {
        scrollTop: rt.transcript.scrollTop,
        atBottom: transcriptFollowsBottom(rt),
    };
}

export function clearTranscriptNodes(rt: TuiRuntime): void {
    clearTranscriptAnchorPadding(rt);
    rt.transcriptResizeAnchor = undefined;
    if (rt.state.entries.length > 0) {
        rt.pendingTranscriptScrollRestore = {
            scrollTop: rt.transcript.scrollTop,
            atBottom: transcriptFollowsBottom(rt),
        };
    } else {
        resumeTuiTranscriptFollow(rt.transcript);
        rt.pendingTranscriptScrollRestore = undefined;
    }
    rt.experimentalTuiHost.clearTranscriptRenderables();
    for (const node of rt.entryNodes) {
        node?.destroyRecursively();
    }
    rt.entryNodes.length = 0;
    rt.entryNodeKinds.length = 0;
    rt.measuredEntryRows.length = 0;
    rt.reasoningRowCaches?.clear();
    rt.materializedEntryStart = 0;
    rt.materializedEntryEnd = 0;
    rt.pendingTranscriptScrollAnchor = undefined;
    rt.transcriptWindowTopSpacer.height = 0;
    rt.transcriptWindowTopSpacer.visible = false;
    rt.transcriptWindowBottomSpacer.height = 0;
    rt.transcriptWindowBottomSpacer.visible = false;
}
