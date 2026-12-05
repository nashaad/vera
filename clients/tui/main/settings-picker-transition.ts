import { beginCreateSession, beginCreateSessionKeepingTyping, currentDraft } from "./session-ops.ts";
import { runModelOperation } from "./model-operations.ts";
import { currentModelAssignmentRows } from "./model-pickers.ts";
import { applySelectedTheme, beginSessionResume, refreshHomeSessions, overrideChangeLabel, formatContextLimit, openCatalogRefreshScopePicker, openPoolVerifyScopePicker, requestCatalogRefresh, requestModelSettingsChange, requestPermissionsChange, requestPoolAdmission, scheduleThemePreview, showStatusNotice, startCatalogRefreshSweep, startPoolVerifySweep, verifyModelInPicker } from "../main.ts";
import { isHomeClient } from "../home-client.ts";
import { holdHomeReasoningEffort } from "./home-reasoning-effort.ts";
import { currentBackgroundCommandCount } from "../background-command-count.ts";
import { modelSwitchCommand } from "../model-switch-command.ts";
import { focusedAgentClient, modelSettingsForOpenPicker } from "../main/agents-dials.ts";
import { requestAgentSettings } from "../main/diagnostics-ops.ts";
import { sendCommand } from "../main/extension-bridge.ts";
import { focusActiveSurface } from "../main/focus-switch.ts";
import { bindModelAssignmentFromPicker, bindModelToAllAssignments, connectProvider, homeNeedsProvider, isModelShortlisted, modelLevelFacts, modelPickerActionOptions, openConfigureEditor, openAssignAllPicker, openModelAssignmentPicker, openProviderEditForm, openProviderPicker } from "../main/model-pickers.ts";
import { enterWizardInstallStep, enterWizardModelStep } from "../main/onboarding-wizard-ops.ts";
import { openSettingsMenuTarget } from "../main/palette-jump.ts";
import { MODEL_DEFAULTS_TITLE, finishConfigurationPicker, forgetProvider, modelDefaultsOptions, openProviderEndpointForm, openRequestOptionsEditor, openSettingsDestination, setProviderEnabled } from "../main/provider-forms.ts";
import { renderState } from "../main/render-state.ts";
import { importSessionFromTui, openImportPicker } from "../main/import-ops.ts";
import { openNamePrompt } from "../main/workspace-ops.ts";
import { MODEL_ASSIGNMENT_SELF_VALUE, REVIEWER_CLEAR_VALUE, handleTuiSettingsPickerKey, startTuiProviderForm, startTuiReasoningPicker, syncTuiModelPicker, tuiPickerAfterSelection, updateTuiSettingsPickerSearch, type TuiExtensionPickerState, type TuiExtensionPickerTransition, type TuiSettingsPickerState, type TuiSettingsPickerTransition } from "../settings-picker.ts";
import { readSessionPreview } from "../session-preview.ts";
import { loadModelPickerPreferences, saveTuiThemePreference, saveModelPickerPreferences, saveTuiLiveReasoningRowsPreference } from "../theme-preference.ts";
import { applyAnimationLevel } from "./animation-level.ts";
import type { TuiRuntime } from "./runtime.ts";
import {
    overrideCaution,
    overrideConflict,
} from "../../../src/engine/override-rows.ts";
import { tuiOverridesResetLevers } from "../overrides-reset-confirm.ts";
import { localRuntimeProvider, runLocalRuntimeAction, switchLocalRuntimeProfile } from "./outrider-control.ts";
import { randomUUID } from "node:crypto";
import { eligibleForDefault } from "../../../src/model/model-operations.ts";
import { VeraConfigError } from "../../../src/config.ts";
import { loadOptionalSetupAwareVeraConfig as loadOptionalVeraConfig } from "../../../src/config/effective.ts";
import { loadPoolFile } from "../../../src/model/pool-file-loader.ts";
import { applyModelSwitch, openModelSwitcher } from "../main/model-switcher-ops.ts";

function browsePreferenceState(
    picker: TuiSettingsPickerState | TuiExtensionPickerState | undefined,
): TuiSettingsPickerState | undefined {
    const state = picker?.kind === "model_menu" ? picker.parent : picker;
    return state?.kind === "model" && state.modelBrowse === "browse" ? state : undefined;
}

export function catalogRefreshSweepProviders(
    picker: TuiSettingsPickerState | undefined,
): readonly string[] {
    if (picker?.kind !== "provider") return [];
    return picker.allOptions
        .filter((row) => row.refreshable === true && row.enabled !== false)
        .map((row) => row.value);
}

export function applySettingsPickerTransition(rt: TuiRuntime, 
    transition:
        | TuiSettingsPickerTransition
        | TuiExtensionPickerTransition,
    countChecked = false,
): void {
    const extensionPickerWasOpen = rt.settingsPicker?.kind === "extension";
    const previousPicker = rt.settingsPicker;
    const leaveParent = transition.state?.kind === "session_leave"
        ? transition.state.parent
        : undefined;
    if (!countChecked && leaveParent?.kind === "session"
        && (previousPicker?.kind === "session" || previousPicker?.kind === "session_preview")
        && rt.dependencies.listSessionPage !== undefined) {
        void currentBackgroundCommandCount(
            rt.dependencies.listSessionPage,
            focusedAgentClient(rt).agentId,
        ).catch(() => undefined).then((count) => {
            if (rt.shuttingDown || rt.settingsPicker !== previousPicker) return;
            const refreshed = { ...leaveParent, backgroundCommandCount: count };
            applySettingsPickerTransition(
                rt,
                handleTuiSettingsPickerKey(refreshed, { name: "enter" }),
                true,
            );
        });
        return;
    }
    const providerParent = previousPicker?.kind === "provider_actions" || previousPicker?.kind === "provider"
        ? previousPicker : undefined;
    const returningToModelPicker = rt.settingsPicker?.kind !== "model"
        && transition.state?.kind === "model";
    rt.settingsPicker = withFreshDefaultsRows(rt, transition.state, previousPicker);
    if (
        "previewSession" in transition
        && transition.previewSession !== undefined
    ) {
        beginSessionPreviewLoad(rt, transition.previewSession.path);
    }
    const previousBrowse = browsePreferenceState(previousPicker);
    const nextBrowse = browsePreferenceState(rt.settingsPicker);
    if (previousBrowse !== undefined && nextBrowse !== undefined) {
        const scopeChanged = previousBrowse.tab !== nextBrowse.tab;
        const viewChanged = previousBrowse.browseView !== nextBrowse.browseView;
        const sortChanged = previousBrowse.browseSort !== nextBrowse.browseSort;
        if (scopeChanged || viewChanged || sortChanged) {
            try {
                const saved = loadModelPickerPreferences();
                saveModelPickerPreferences({
                    scope: scopeChanged ? nextBrowse.tab === "all" ? "all" : "pool" : saved.scope,
                    view: viewChanged ? nextBrowse.browseView ?? "standard" : saved.view,
                    sort: sortChanged ? nextBrowse.browseSort ?? "library" : saved.sort,
                });
            } catch (error) {
                showStatusNotice(rt, `Could not save model picker preferences: ${String(error)}`);
            }
        }
    }
    if (
        extensionPickerWasOpen
        && transition.selection?.kind === "extension"
    ) {
        const pending = rt.pendingExtensionPicker;
        rt.pendingExtensionPicker = undefined;
        pending?.removeAbortListener();
        pending?.resolve({
            outcome: "selected",
            rowId: transition.selection.rowId,
            actionId: transition.selection.actionId,
        });
        rt.settingsPickerView.surface.visible = false;
        focusActiveSurface(rt);
        renderState(rt);
        return;
    } else if (
        extensionPickerWasOpen
        && transition.state === undefined
        && transition.selection === undefined
    ) {
        const pending = rt.pendingExtensionPicker;
        rt.pendingExtensionPicker = undefined;
        pending?.removeAbortListener();
        pending?.resolve({ outcome: "cancelled" });
        rt.settingsPickerView.surface.visible = false;
        focusActiveSurface(rt);
        renderState(rt);
        return;
    }
    if (
        rt.activeConfigurationRequest !== undefined
        && previousPicker?.kind === "model_assignment"
        && previousPicker.modelAssignment === "subagents"
        && transition.selection === undefined
        && (
            transition.state === undefined
            || transition.state === previousPicker.parent
        )
    ) {
        finishConfigurationPicker(rt);
        return;
    }
    if (
        "previewTheme" in transition
        && transition.previewTheme !== undefined
    ) {
        scheduleThemePreview(rt, transition.previewTheme);
    }
    if (
        "trashCandidate" in transition
        && transition.trashCandidate !== undefined
    ) {
        rt.sessionTrashCandidate = transition.trashCandidate;
    }
    if (
        "importScope" in transition
        && transition.importScope !== undefined
    ) {
        openImportPicker(rt, transition.importScope);
        return;
    }
    if (
        "renameCandidate" in transition
        && transition.renameCandidate !== undefined
    ) {
        openNamePrompt(rt, 
            {
                kind: "session",
                sessionId: transition.renameCandidate.sessionId,
            },
            transition.renameCandidate.label,
            previousPicker?.kind === "extension"
                ? undefined
                : previousPicker,
            transition.renameCandidate.value,
        );
        return;
    }
    const requestOptionsPane = previousPicker?.kind === "model"
        ? previousPicker
        : transition.state?.kind === "model"
            ? transition.state
            : undefined;
    if (
        "requestOptions" in transition
        && transition.requestOptions !== undefined
        && requestOptionsPane !== undefined
    ) {
        openRequestOptionsEditor(rt, 
            transition.requestOptions,
            requestOptionsPane,
        );
        return;
    }
    if (
        "runtimeAction" in transition
        && transition.runtimeAction !== undefined
    ) {
        runLocalRuntimeAction(
            rt,
            transition.runtimeAction.action,
            (provider) => { enterWizardModelStep(rt, provider); },
        );
        return;
    }
    if ("openProviders" in transition && transition.openProviders === true) {
        openProviderPicker(rt, 
            rt.settingsPicker?.kind === "model"
                ? rt.settingsPicker
                : previousPicker?.kind === "extension"
                ? undefined
                : previousPicker,
        );
        return;
    }
    if (
        "forgetProvider" in transition
        && transition.forgetProvider !== undefined
    ) {
        forgetProvider(rt, 
            transition.forgetProvider,
            previousPicker?.kind === "provider"
                ? previousPicker.parent
                : undefined,
        );
        return;
    }
    if (
        "toggleProviderEnabled" in transition
        && transition.toggleProviderEnabled !== undefined
    ) {
        setProviderEnabled(rt,
            transition.toggleProviderEnabled.provider,
            transition.toggleProviderEnabled.enabled,
            previousPicker?.kind === "provider" ? previousPicker : undefined,
        );
        return;
    }
    if (
        "editProvider" in transition
        && transition.editProvider !== undefined
    ) {
        openProviderEditForm(rt, 
            transition.editProvider,
            providerParent,
        );
        return;
    }
    if (
        "editEndpoint" in transition
        && transition.editEndpoint !== undefined
    ) {
        openProviderEndpointForm(rt, 
            transition.editEndpoint,
            providerParent,
        );
        return;
    }
    if (
        "declareProvider" in transition
        && transition.declareProvider === true
    ) {
        rt.providerForm = startTuiProviderForm(
            previousPicker?.kind === "provider" ? previousPicker : undefined,
        );
        rt.settingsPicker = undefined;
        rt.composer.blur();
        renderState(rt);
        focusActiveSurface(rt);
        return;
    }
    if (
        "refreshCatalog" in transition
        && transition.refreshCatalog !== undefined
    ) {
        requestCatalogRefresh(rt, transition.refreshCatalog);
        return;
    }
    if (
        "refreshCatalogScope" in transition
        && transition.refreshCatalogScope === true
    ) {
        openCatalogRefreshScopePicker(rt);
        return;
    }
    if ("poolVerifySweep" in transition && transition.poolVerifySweep === true) {
        openPoolVerifyScopePicker(rt);
        return;
    }
    if ("poolVerify" in transition && transition.poolVerify !== undefined) {
        verifyModelInPicker(rt, 
            transition.poolVerify.provider,
            transition.poolVerify.model,
        );
        return;
    }
    if ("poolName" in transition && transition.poolName !== undefined) {
        openNamePrompt(rt, 
            {
                kind: "pool",
                provider: transition.poolName.provider,
                model: transition.poolName.model,
            },
            transition.poolName.label,
            previousPicker?.kind === "extension" ? undefined : previousPicker,
            previousPicker?.kind === "model" && previousPicker.modelBrowse === "favorites" ? transition.poolName.label : undefined,
        );
        return;
    }
    if ("poolMove" in transition && transition.poolMove !== undefined) {
        const move = transition.poolMove;
        sendCommand(rt, {
            type: "pool_move",
            requestId: randomUUID(),
            provider: move.provider,
            model: move.model,
            delta: move.delta,
        });
        return;
    }
    if ("refreshAllCatalogs" in transition && transition.refreshAllCatalogs) {
        startCatalogRefreshSweep(rt, catalogRefreshSweepProviders(
            previousPicker?.kind === "provider" ? previousPicker : undefined,
        ));
        return;
    }
    if ("poolBulk" in transition && transition.poolBulk !== undefined) {
        const bulk = transition.poolBulk;
        const bound = currentModelAssignmentRows(rt).filter((slot) => slot.declared.some((entry) =>
            bulk.models.some((model) => model.provider === entry.provider && model.model === entry.model)));
        if (bulk.action === "remove" && bound.length > 0) {
            openRemovalRecovery(rt, bound);
            renderState(rt);
            return;
        }
        runModelOperation(rt, { operation: bulk.action === "add" ? "keep" : "unkeep", models: bulk.models.flatMap((model) =>
            model.provider === undefined || model.model === undefined ? [] : [{ provider: model.provider, model: model.model }]) });
        return;
    }
    if ("poolToggle" in transition && transition.poolToggle !== undefined) {
        const toggle = transition.poolToggle;
        const bound = currentModelAssignmentRows(rt).filter((slot) => slot.declared.some((entry) =>
            entry.provider === toggle.provider && entry.model === toggle.model));
        if (toggle.action === "remove" && bound.length > 0) {
            openRemovalRecovery(rt, bound);
            renderState(rt);
            return;
        }
        // The More menu hands the toggle back with the browse page as its next
        // state, so the path is chosen on where the toggle lands.
        const browsing = (previousPicker?.kind === "model" && previousPicker.modelBrowse !== undefined)
            || (transition.state?.kind === "model" && transition.state.modelBrowse !== undefined);
        if (browsing) {
            runModelOperation(rt, { operation: toggle.action === "add" ? "keep" : "unkeep",
                models: [{ provider: toggle.provider, model: toggle.model }] });
            return;
        }
        rt.poolChangeUndo = undefined;
        if (rt.settingsPicker?.kind === "model") {
            rt.settingsPicker = {
                ...rt.settingsPicker,
                canUndoPoolChange: false,
            };
        }
        if (toggle.action === "add") {
            const pickerSettings = modelSettingsForOpenPicker(rt, 
                rt.state.modelSettings,
            );
            if (
                isModelShortlisted(rt, 
                    pickerSettings,
                    toggle.provider,
                    toggle.model,
                )
            ) {
                if (rt.settingsPicker?.kind === "model") {
                    rt.settingsPicker = syncTuiModelPicker(
                        rt.settingsPicker,
                        {
                            ...(pickerSettings ?? {}),
                            actionOptions: modelPickerActionOptions(rt, 
                                pickerSettings,
                            ),
                        },
                    );
                }
                showStatusNotice(rt, 
                    `${toggle.provider}/${toggle.model} is already in your favorites`,
                );
                renderState(rt);
                return;
            }
            const requestId = requestPoolAdmission(rt, 
                toggle.provider,
                toggle.model,
            );
            rt.pendingPoolName = {
                requestId,
                provider: toggle.provider,
                model: toggle.model,
                label: `${toggle.provider}/${toggle.model}`,
            };
            rt.pendingPoolChanges.set(requestId, {
                action: "remove",
                provider: toggle.provider,
                model: toggle.model,
            });
            return;
        }
        const removed = rt.state.modelSettings?.pooled?.find((entry) =>
            entry.provider === toggle.provider
            && entry.model === toggle.model
        );
        const requestId = randomUUID();
        rt.pendingPoolChanges.set(requestId, {
            action: "add",
            provider: toggle.provider,
            model: toggle.model,
            ...(removed?.poolName === undefined
                ? {}
                : { poolName: removed.poolName }),
        });
        sendCommand(rt, {
            type: "pool_remove",
            requestId,
            provider: toggle.provider,
            model: toggle.model,
        });
    }
    if (
        "undoPoolChange" in transition
        && transition.undoPoolChange === true
        && rt.poolChangeUndo !== undefined
    ) {
        const undo = rt.poolChangeUndo;
        if (rt.settingsPicker?.kind === "model") {
            rt.settingsPicker = {
                ...rt.settingsPicker,
                canUndoPoolChange: false,
            };
        }
        if (undo.action === "remove") {
            const requestId = randomUUID();
            rt.pendingPoolUndos.set(requestId, {
                undo,
                completesOnSettings: true,
            });
            sendCommand(rt, {
                type: "pool_remove",
                requestId,
                provider: undo.provider,
                model: undo.model,
            });
        } else {
            const requestId = requestPoolAdmission(rt, 
                undo.provider,
                undo.model,
            );
            rt.pendingPoolUndos.set(requestId, {
                undo,
                completesOnSettings: undo.poolName === undefined,
            });
        }
        return;
    }
    if (transition.selection !== undefined) {
        const selection = transition.selection;
        if (selection.kind === "extension") {
            return;
        }
        if (selection.kind === "configure") {
            closeSettingsPickerSurface(rt);
            renderState(rt);
            void openConfigureEditor(rt, selection.file);
            return;
        }
        const switchPane = previousPicker?.kind === "model" && previousPicker.modelBrowse === "browse"
            ? previousPicker
            : previousPicker?.kind === "reasoning" && previousPicker.pendingModel?.modelPaneState?.modelBrowse === "browse"
            ? previousPicker.pendingModel.modelPaneState
            : undefined;
        const fromSwitcher = previousPicker?.kind === "reasoning"
            && previousPicker.pendingModel !== undefined
            && previousPicker.pendingModel.modelPaneState === undefined;
        if (selection.kind === "model" && fromSwitcher) {
            closeSettingsPickerSurface(rt);
            applyModelSwitch(rt, {
                provider: selection.provider,
                model: selection.model,
                ...(selection.reasoningEffort === undefined
                    ? {}
                    : { reasoningEffort: selection.reasoningEffort }),
            });
            return;
        }
        if (selection.kind === "model" && switchPane !== undefined) {
            const levels = selection.reasoningEffort === undefined
                ? modelLevelFacts(rt, selection.provider, selection.model)
                : undefined;
            if (levels !== undefined && levels.levels.length > 0) {
                rt.settingsPicker = startTuiReasoningPicker(levels.levels, levels.defaultLevel,
                    rt.state.modelSettings?.reasoningEffort,
                    { provider: selection.provider, model: selection.model, modelPaneState: switchPane });
                rt.composer.blur();
                rt.settingsPickerView.update(rt.settingsPicker);
                rt.settingsPickerView.focus();
                renderState(rt);
                return;
            }
            const target = rt.settingsPickerAgent ?? focusedAgentClient(rt);
            const keptEffort = selection.reasoningEffort;
            const apply = () => {
                const client = isHomeClient(target) ? focusedAgentClient(rt) : target;
                void client.send(modelSwitchCommand({ provider: selection.provider, model: selection.model,
                    ...(keptEffort === undefined ? {} : { reasoningEffort: keptEffort }) }))
                    .catch((error) => { showStatusNotice(rt, String(error)); renderState(rt); });
                const chosen = keptEffort === undefined ? selection.model : `${selection.model} (${keptEffort})`;
                showStatusNotice(rt, `${chosen}. Applies to the next request. Not added to your favorites.`);
                renderState(rt);
                // A local runtime serves one profile at a time, so picking one of its
                // models is also the instruction to load it. Last, because what it is
                // doing is the more useful of the two notices while it is doing it.
                if (localRuntimeProvider()?.id === selection.provider) {
                    switchLocalRuntimeProfile(rt, selection.model);
                }
            };
            if (isHomeClient(target)) {
                beginCreateSessionKeepingTyping(rt, currentDraft(rt), apply);
            } else apply();
        } else if (selection.kind === "model") {
            const chosenLevels = selection.reasoningEffort === undefined
                ? modelLevelFacts(rt, selection.provider, selection.model)
                : undefined;
            if (
                chosenLevels !== undefined
                && chosenLevels.levels.length > 0
                && previousPicker?.kind === "model"
            ) {
                rt.settingsPicker = startTuiReasoningPicker(
                    chosenLevels.levels,
                    chosenLevels.defaultLevel,
                    rt.state.modelSettings?.reasoningEffort,
                    {
                        provider: selection.provider,
                        model: selection.model,
                        modelPaneState: previousPicker,
                    },
                );
                rt.composer.blur();
                rt.settingsPickerView.update(rt.settingsPicker);
                rt.settingsPickerView.focus();
                renderState(rt);
                return;
            }
            const chosen = selection.reasoningEffort === undefined
                ? `${selection.provider}/${selection.model}`
                : `${selection.provider}/${selection.model} (${selection.reasoningEffort})`;
            requestModelSettingsChange(rt, 
                {
                    provider: selection.provider,
                    model: selection.model,
                    ...(selection.reasoningEffort === undefined
                        ? {}
                        : { reasoningEffort: selection.reasoningEffort }),
                },
                `model → ${chosen}`,
                `the model to ${chosen}`,
                rt.settingsPickerAgent,
            );
            // A local runtime serves one profile at a time, so picking one of
            // its models is also the instruction to load it.
            if (localRuntimeProvider()?.id === selection.provider) {
                switchLocalRuntimeProfile(rt, selection.model);
            }
        } else if (selection.kind === "provider") {
            const asked = connectProvider(rt, 
                selection.providerId,
                providerParent ?? (previousPicker?.kind === "extension"
                    ? undefined
                    : previousPicker),
            );
            // A provider that needs no credential has cleared the key gate by
            // being chosen, so an unfinished flow carries on to the model step
            // rather than stopping on the notice.
            if (asked === "install") {
                enterWizardInstallStep(rt, selection.providerId);
            } else if (asked === "none" && homeNeedsProvider(rt)) {
                enterWizardModelStep(rt, selection.providerId);
            }
            return;
        } else if (selection.kind === "reasoning") {
            const target = rt.settingsPickerAgent ?? focusedAgentClient(rt);
            if (isHomeClient(target)) {
                holdHomeReasoningEffort(rt, selection.reasoningEffort);
            } else {
                requestModelSettingsChange(rt, 
                    { reasoningEffort: selection.reasoningEffort },
                    `reasoning → ${selection.reasoningEffort}`,
                    `reasoning to ${selection.reasoningEffort}`,
                    rt.settingsPickerAgent,
                );
            }
        } else if (selection.kind === "permissions") {
            if (selection.mode === "full_access") {
                rt.confirmingFullAccess = true;
                rt.confirmingFullAccessAgent = rt.settingsPickerAgent;
            } else {
                requestPermissionsChange(rt, 
                    selection.mode,
                    rt.settingsPickerAgent,
                );
            }
        } else if (selection.kind === "theme") {
            rt.themeName = selection.theme;
            saveTuiThemePreference(rt.themeName);
            void applySelectedTheme(rt, rt.themeName, true);
        } else if (selection.kind === "animation") {
            applyAnimationLevel(rt, selection.level);
        } else if (selection.kind === "live_reasoning_rows") {
            rt.liveReasoningRows = selection.rows;
            saveTuiLiveReasoningRowsPreference(selection.rows);
        } else if (selection.kind === "context_limit") {
            const label = selection.limit === null
                ? "Auto"
                : formatContextLimit(rt, selection.limit);
            requestModelSettingsChange(rt, 
                { contextLimit: selection.limit },
                `context limit → ${label}`,
                `context limit to ${label}`,
                rt.settingsPickerAgent,
            );
        } else if (selection.kind === "overrides") {
            // A reset drops every lever at once, which no rule can refuse.
            const valuePane = previousPicker?.kind === "override_value"
                ? previousPicker
                : undefined;
            const refusal = valuePane === undefined || selection.patch === null
                ? undefined
                : overrideConflict(
                    valuePane.overrides?.rows ?? [],
                    selection.patch,
                );
            if (valuePane !== undefined && refusal !== undefined) {
                // The pane stays open on the value that was turned down. A
                // status notice would say this behind the picker covering it,
                // and the user is looking at the list they must pick from.
                rt.settingsPicker = valuePane;
                rt.pickerTipKind = valuePane.kind;
                rt.settingsPickerView.tip = { tone: "refusal", text: refusal };
                rt.composer.blur();
                rt.settingsPickerView.update(valuePane);
                rt.settingsPickerView.focus();
                renderState(rt);
                return;
            }
            const caution = valuePane === undefined || selection.patch === null
                ? undefined
                : overrideCaution(
                    valuePane.overrides?.rows ?? [],
                    selection.patch,
                );
            if (valuePane !== undefined && selection.patch !== null && caution !== undefined) {
                // Nothing is written until the answer comes back, and Escape lands back on this value list.
                rt.overridesConfirm = {
                    kind: "caution",
                    text: caution,
                    patch: selection.patch,
                    next: tuiPickerAfterSelection(selection, valuePane),
                };
                rt.settingsPicker = valuePane;
                rt.settingsPickerView.update(valuePane);
                rt.composer.blur();
                rt.overridesResetConfirmView.update(rt.overridesConfirm);
                rt.overridesResetConfirmView.box.focus();
                renderState(rt);
                return;
            }
            const clearing = selection.patch === null
                ? tuiOverridesResetLevers(
                    previousPicker?.kind === "overrides_settings"
                        ? previousPicker.overrides?.rows ?? []
                        : [],
                )
                : [];
            if (clearing.length > 0) {
                // Nothing is written until the answer comes back. The pane
                // behind stays as it was, so cancelling leaves no trace.
                rt.overridesConfirm = { kind: "reset", levers: clearing };
            } else {
                requestModelSettingsChange(rt, 
                    { overrides: selection.patch },
                    overrideChangeLabel(selection.patch),
                    overrideChangeLabel(selection.patch),
                    rt.settingsPickerAgent,
                );
            }
        } else if (selection.kind === "menu") {
            rt.settingsPicker = undefined;
            openSettingsMenuTarget(rt, 
                selection.target,
                previousPicker?.kind === "extension"
                    ? undefined
                    : previousPicker,
            );
            return;
        } else if (selection.kind === "reviewer") {
            let bindingError: string | undefined;
            try {
                if (previousPicker?.kind === "reviewer"
                    && selection.provider !== undefined && selection.model !== undefined
                    && startClassifierEffortStep(rt, previousPicker, selection.provider, selection.model, selection.slot)) return;
                if (selection.model !== undefined && selection.provider !== undefined
                    && verifiesBeforeAssigning(rt, transition, previousPicker, selection.provider, selection.model)) return;
                bindingError = bindModelAssignmentFromPicker(rt, {
                    assignment: "reviewer",
                    ...(selection.provider === undefined ? {} : { provider: selection.provider }),
                    ...(selection.model === undefined ? {} : { model: selection.model }),
                    ...(selection.reasoningEffort === undefined ? {} : { reasoningEffort: selection.reasoningEffort }),
                    ...(selection.slot === "fallback" ? { failsafe: true } : {}),
                }, { keepFavorite: false });
            } catch (error) {
                bindingError = configReadFailure(error);
            }
            if (bindingError !== undefined) {
                rt.settingsPicker = previousPicker;
                showStatusNotice(rt, bindingError);
                renderState(rt);
                focusActiveSurface(rt);
                return;
            }
        } else if (selection.kind === "pool_verify_scope") {
            startPoolVerifySweep(rt, selection.onlyUnverified, selection.provider);
            return;
        } else if (selection.kind === "catalog_refresh_scope") {
            startCatalogRefreshSweep(rt, selection.providers);
            return;
        } else if (selection.kind === "model_shortlist_open"
            || selection.kind === "model_defaults_open") {
            openSettingsDestination(rt, {
                kind: selection.kind === "model_shortlist_open"
                    ? "model_shortlist" : "model_assignments",
            }, {
                ...(rt.settingsPicker?.kind === "model"
                    ? { parent: rt.settingsPicker } : {}),
            });
            return;
        } else if (selection.kind === "model_assignment_browse") {
            openSettingsDestination(rt, { kind: "model_shortlist" }, {
                parent: previousPicker?.kind === "extension" ? undefined : previousPicker,
            });
            return;
        } else if (selection.kind === "model_assignment_open") {
            openSettingsDestination(rt, 
                {
                    kind: "model_assignment",
                    assignment: selection.assignment,
                },
                {
                    parent: previousPicker?.kind === "extension"
                        ? undefined
                        : previousPicker,
                },
            );
            return;
        } else if (selection.kind === "model_assignment_all_open") {
            openAssignAllPicker(rt, previousPicker?.kind === "extension" ? undefined : previousPicker);
            return;
        } else if (selection.kind === "model_assignment_all") {
            let bindingError: string | undefined;
            try {
                if (verifiesBeforeAssigning(rt, transition, previousPicker, selection.provider, selection.model)) return;
                bindingError = bindModelToAllAssignments(rt, selection.provider, selection.model);
            } catch (error) {
                bindingError = configReadFailure(error);
            }
            if (bindingError !== undefined) {
                rt.settingsPicker = previousPicker?.kind === "model_assignment"
                    ? { ...previousPicker, subtitle: bindingError }
                    : previousPicker;
                showStatusNotice(rt, bindingError);
                renderState(rt);
                focusActiveSurface(rt);
                return;
            }
        } else if (selection.kind === "model_assignment") {
            let bindingError: string | undefined;
            try {
                if (selection.assignment === "reviewer" && previousPicker?.kind === "model_assignment"
                    && selection.provider !== undefined && selection.model !== undefined
                    && startClassifierEffortStep(rt, previousPicker, selection.provider, selection.model, "primary")) return;
                if (selection.model !== undefined && selection.provider !== undefined
                    && selection.remove !== true && selection.clear !== true && selection.allowSelf === undefined
                    && verifiesBeforeAssigning(rt, transition, previousPicker, selection.provider, selection.model)) return;
                bindingError = bindModelAssignmentFromPicker(rt, selection);
            } catch (error) {
                bindingError = configReadFailure(error);
            }
            if (bindingError !== undefined) {
                rt.settingsPicker = previousPicker?.kind === "model_assignment"
                    ? { ...previousPicker, subtitle: bindingError }
                    : previousPicker;
                showStatusNotice(rt, bindingError);
                renderState(rt);
                focusActiveSurface(rt);
                return;
            }
            if (selection.assignment === "subagents") {
                const assignmentPane = previousPicker?.kind
                        === "model_assignment"
                    ? previousPicker
                    : previousPicker !== undefined
                            && "pendingModel" in previousPicker
                            && previousPicker.pendingModel?.modelPaneState?.kind
                            === "model_assignment"
                    ? previousPicker.pendingModel.modelPaneState
                    : undefined;
                const selectedValue = selection.allowSelf !== undefined
                    ? MODEL_ASSIGNMENT_SELF_VALUE
                    : selection.clear === true
                    ? REVIEWER_CLEAR_VALUE
                    : selection.model === undefined
                    ? undefined
                    : `${selection.provider ?? ""}/${selection.model}`;
                openModelAssignmentPicker(rt, 
                    "subagents",
                    assignmentPane?.parent,
                    selectedValue,
                    assignmentPane?.query,
                );
                return;
            }
        } else if (selection.kind === "session") {
            beginSessionResume(rt, 
                selection.sessionPath,
                selection.sessionId,
                false,
                false,
                selection.sourceDisposition,
                "attach",
            );
            return;
        } else if (selection.kind === "session_import") {
            closeSettingsPickerSurface(rt);
            importSessionFromTui(rt, selection.path);
            renderState(rt);
            return;
        } else if (selection.kind === "session_create_leave") {
            closeSettingsPickerSurface(rt);
            beginCreateSession(rt, selection.sourceDisposition);
            return;
        }
        rt.settingsPicker = rt.confirmingFullAccess
                || previousPicker?.kind === "extension"
            ? undefined
            : withFreshDefaultsRows(rt, tuiPickerAfterSelection(selection, previousPicker), previousPicker);
    }
    if (rt.sessionTrashCandidate !== undefined) {
        rt.composer.blur();
        rt.sessionTrashConfirmView.update(rt.sessionTrashCandidate.label);
        rt.sessionTrashConfirmView.box.focus();
    } else if (rt.providerForgetCandidate !== undefined) {
        rt.composer.blur();
        rt.providerForgetConfirmView.update(rt.providerForgetCandidate.label, (rt.state.modelSettings?.pooled ?? []).filter((row) => row.provider === rt.providerForgetCandidate?.providerId).length);
        rt.providerForgetConfirmView.box.focus();
    } else if (rt.overridesConfirm !== undefined) {
        rt.composer.blur();
        rt.overridesResetConfirmView.update(rt.overridesConfirm);
        rt.overridesResetConfirmView.box.focus();
    } else if (rt.settingsPicker === undefined) {
        closeSettingsPickerSurface(rt);
        if (previousPicker?.kind === "model" && previousPicker.returnToSwitcher === true
            && transition.selection === undefined) {
            openModelSwitcher(rt);
        }
    } else {
        rt.composer.blur();
        rt.settingsPickerView.update(rt.settingsPicker);
        rt.settingsPickerView.focus();
    }
    if (returningToModelPicker) {
        requestAgentSettings(rt, focusedAgentClient(rt));
    }
    renderState(rt);
}

function startClassifierEffortStep(
    rt: TuiRuntime,
    previous: TuiSettingsPickerState,
    provider: string,
    model: string,
    slot: "primary" | "fallback",
): boolean {
    const facts = modelLevelFacts(rt, provider, model);
    if (facts === undefined || facts.levels.length === 0) return false;
    const current = currentModelAssignmentRows(rt)
        .find((row) => row.assignment === "reviewer")?.declared[slot === "primary" ? 0 : 1];
    const currentEffort = current?.provider === provider && current.model === model
        ? current.reasoning_effort
        : undefined;
    rt.settingsPicker = startTuiReasoningPicker(facts.levels, facts.defaultLevel, currentEffort, {
        provider,
        model,
        modelPaneState: previous,
        ...(previous.kind === "reviewer" ? { reviewerSlot: slot } : { assignment: "reviewer" }),
    });
    rt.composer.blur();
    rt.settingsPickerView.update(rt.settingsPicker);
    rt.settingsPickerView.focus();
    renderState(rt);
    return true;
}

function beginSessionPreviewLoad(rt: TuiRuntime, path: string): void {
    void readSessionPreview(path).then((lines) => {
        applySessionPreviewLines(rt, path, lines);
    }).catch((error) => {
        const message = error instanceof Error ? error.message : String(error);
        applySessionPreviewLines(rt, path, [`Could not read conversation: ${message}`]);
    });
}

function applySessionPreviewLines(
    rt: TuiRuntime,
    path: string,
    lines: readonly string[],
): void {
    if (rt.shuttingDown) return;
    const open = rt.settingsPicker;
    if (open?.kind !== "session_preview" || open.previewSessionPath !== path) {
        return;
    }
    rt.settingsPicker = {
        ...open,
        previewLines: lines,
        previewScroll: 0,
        loading: false,
    };
    rt.settingsPickerView.update(rt.settingsPicker);
    rt.settingsPickerView.focus();
    renderState(rt);
}

/** The reset was confirmed: clear every lever the card named. The pane behind the card stays open, and the cleared rows arrive on it. */
export function applyOverridesReset(rt: TuiRuntime): void {
    rt.overridesConfirm = undefined;
    requestModelSettingsChange(
        rt,
        { overrides: null },
        overrideChangeLabel(null),
        overrideChangeLabel(null),
        rt.settingsPickerAgent,
    );
    focusActiveSurface(rt);
    renderState(rt);
}

/** The cautioned pick was confirmed: write it and move on as an ordinary pick would. */
export function applyOverrideCaution(rt: TuiRuntime): void {
    const confirm = rt.overridesConfirm;
    rt.overridesConfirm = undefined;
    if (confirm?.kind !== "caution") {
        return;
    }
    rt.settingsPicker = confirm.next;
    if (rt.settingsPicker === undefined) {
        closeSettingsPickerSurface(rt);
    } else {
        rt.settingsPickerView.update(rt.settingsPicker);
    }
    requestModelSettingsChange(
        rt,
        { overrides: confirm.patch },
        overrideChangeLabel(confirm.patch),
        overrideChangeLabel(confirm.patch),
        rt.settingsPickerAgent,
    );
    focusActiveSurface(rt);
    renderState(rt);
}

// The defaults list is built on open, so a child picker may have just changed a row under it.
function withFreshDefaultsRows(
    rt: TuiRuntime,
    next: TuiSettingsPickerState | TuiExtensionPickerState | undefined,
    previous: TuiSettingsPickerState | TuiExtensionPickerState | undefined,
): TuiSettingsPickerState | TuiExtensionPickerState | undefined {
    if (next?.kind !== "model_defaults" || next.title !== MODEL_DEFAULTS_TITLE || previous?.kind === "model_defaults") {
        return next;
    }
    const options = modelDefaultsOptions(rt);
    const rebuilt = { ...next, allOptions: options, options };
    return rebuilt.query === ""
        ? rebuilt
        : updateTuiSettingsPickerSearch(rebuilt, rebuilt.query).state ?? rebuilt;
}

// The picker is already closed when a save reads the file, so a broken config must reopen it like a refusal.
function configReadFailure(error: unknown): string {
    if (error instanceof VeraConfigError) return error.message;
    throw error;
}

// With verify_model_assignments on, an unverified model is checked first and the
// transition is replayed only if it passes. Returns true when it took over.
function verifiesBeforeAssigning(
    rt: TuiRuntime,
    transition: TuiSettingsPickerTransition | TuiExtensionPickerTransition,
    previousPicker: TuiSettingsPickerState | TuiExtensionPickerState | undefined,
    provider: string,
    model: string,
): boolean {
    if (loadOptionalVeraConfig()?.verify_model_assignments !== true
        || eligibleForDefault(loadPoolFile({ projectRoot: process.cwd() }).merged, { provider, model }, { requireVerified: true })) {
        return false;
    }
    const operate = rt.dependencies.operateModels;
    if (operate === undefined || previousPicker === undefined || previousPicker.kind === "extension") {
        rt.settingsPicker = previousPicker;
        showStatusNotice(rt, "Verification is unavailable. The default was not changed.");
        renderState(rt);
        return true;
    }
    // A settings snapshot can rebuild the picker mid-check, so match by id, not identity.
    const verificationId = randomUUID();
    rt.settingsPicker = { ...previousPicker, loading: true, subtitle: "Verifying model before assignment. Esc cancels assignment.", verificationId };
    renderState(rt); focusActiveSurface(rt);
    let passed = false;
    let reason = "Verification failed. The default was not changed.";
    void operate({ operation: "verify", models: [{ provider, model }] }, (result) => {
        passed = result.status === "passed";
        reason = result.reason?.trim() || reason;
    }, focusedAgentClient(rt).workspace).then(() => {
        const current = rt.settingsPicker;
        if (current === undefined || current.kind === "extension" || current.verificationId !== verificationId) return;
        const restored = { ...current, loading: previousPicker.loading, subtitle: previousPicker.subtitle, verificationId: undefined };
        rt.settingsPicker = restored;
        if (passed && eligibleForDefault(loadPoolFile({ projectRoot: process.cwd() }).merged, { provider, model }, { requireVerified: true })) applySettingsPickerTransition(rt, transition);
        else {
            if (passed) reason = "Verification could not be confirmed or the model is not permitted. The default was not changed.";
            rt.settingsPicker = { ...restored, subtitle: reason };
            showStatusNotice(rt, reason); renderState(rt); focusActiveSurface(rt);
        }
    }).catch((error) => {
        const current = rt.settingsPicker;
        if (current === undefined || current.kind === "extension" || current.verificationId !== verificationId) return;
        rt.settingsPicker = { ...current, loading: previousPicker.loading, subtitle: `Verification failed: ${String(error)}`, verificationId: undefined };
        renderState(rt); focusActiveSurface(rt);
    });
    return true;
}

export function closeSettingsPickerSurface(rt: TuiRuntime): void {
    rt.settingsPickerView.surface.visible = false;
    rt.settingsPickerAgent = undefined;
    if (rt.pendingUiRequest === undefined) {
        rt.composer.focus();
    }
    // A picker is where a provider gets connected, so the cold card may no
    // longer be cold once one closes.
    if (isHomeClient(rt.client)) {
        void refreshHomeSessions(rt);
    }
}

function openRemovalRecovery(rt: TuiRuntime, bound: ReturnType<typeof currentModelAssignmentRows>): void {
    const parent = rt.settingsPicker?.kind === "model" ? rt.settingsPicker : undefined;
    const options = bound.map((slot) => ({ value: slot.assignment, label: `Reassign ${slot.label}`,
        description: slot.declared.map((model) => `${model.provider}/${model.model}`).join(", ") }));
    rt.settingsPicker = { kind: "model_defaults", title: "Cannot remove a bound model", subtitle:
        `Bound to ${bound.map((slot) => slot.label).join(", ")}. Reassign a slot below, or Esc to cancel. Nothing was removed.`,
        query: "", selectedIndex: 0, allOptions: options, options, parent };
    focusActiveSurface(rt);
}
