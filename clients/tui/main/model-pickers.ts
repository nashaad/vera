import { providerSetupRequired } from "../../../src/providers/provider-sign-in.ts";
import type { ProviderSignInStatus } from "../../../src/providers/provider-sign-in.ts";
import { isRefreshableProvider } from "../../../src/model/refreshable-providers.ts";
import { providerCatalogsOf } from "../../../src/host/model-catalog-settings.ts";
import { connectedProviderCatalogs } from "../../../src/providers/catalog-state.ts";
import { providerEnabled } from "../../../src/providers/provider-enabled.ts";
import { createAuthStorage } from "../../../src/providers/auth-storage.ts";
import { readProviderCatalogSnapshot } from "../../../src/model/catalog-cache.ts";
import { initialModelBrowseScope, modelBrowse } from "../model-browse.ts";
import { updateTuiSettingsPickerSearch } from "../settings-picker.ts";
import { loadOptionalSetupAwareVeraConfig as loadOptionalVeraConfig } from "../../../src/config/effective.ts";
import { lastGoodConfigNotice, readLastGoodConfig } from "./last-good-config.ts";
import type { ModelAssignmentId, ModelAssignmentRow } from "../../../src/config/model-assignments.ts";
import { addedModel, assignModelToAll, assignmentRefusal, assignmentRows, modelRefusal, needsFavorite, writeAssignmentEdit, type AssignmentEdit, type EditedAssignment } from "../../../src/model/assignment-edits.ts";
import type { ReasoningLevel, ReasoningLevelId } from "../../../src/model/catalog-shape.ts";
import { levelsForModel } from "../../../src/model/catalog-view.ts";
import { loadPoolFile, userPoolFilePath } from "../../../src/model/pool-file-loader.ts";
import { openGate, providerAnswerLabel, type OnboardingInput } from "../../../src/providers/onboarding.ts";
import { configuredProviders, findConfiguredProvider, isProviderConnected, setupProviders, type ProviderDescriptor } from "../../../src/providers/registry.ts";
import { openFileInEditor, veraConfigPath } from "../../editor.ts";
import { isHomeClient } from "../home-client.ts";
import { closeSettingsPickerSurface, defaultLoginProvider, requestCatalogRefresh, showModeToast } from "../main.ts";
import { focusedAgentClient, focusedAgentState } from "../main/agents-dials.ts";
import { adoptStandingNudgesState } from "../main/chrome.ts";
import { requestAgentSettings } from "../main/diagnostics-ops.ts";
import { sendCommand } from "../main/extension-bridge.ts";
import { focusActiveSurface } from "../main/focus-switch.ts";
import { runModelOperation } from "../main/model-operations.ts";
import { refreshLocalRuntimeStatus } from "../main/outrider-control.ts";
import { renderState } from "../main/render-state.ts";
import { reloadTuiThemeCatalog } from "../theme-catalog.ts";
import { renderSidebarAgent } from "../main/sidebar-pane.ts";
import { renderPermissionInspection } from "../permission-inspection.ts";
import { startTuiPreferencesList } from "../preferences-list.ts";
import { startTuiSecretPrompt } from "../secret-prompt.ts";
import { startTuiAssignAllPicker, startTuiConfigurePicker, startTuiModelAssignmentPicker, startTuiProviderForm, startTuiProviderPicker, startTuiReasoningPicker, startTuiReviewerMenu, startTuiReviewerPicker, startTuiSettingsPicker, switchedModelTab, tuiModelActionOptions, tuiModelAssignmentOptions, tuiProviderGroup, withTuiPickerParent, type TuiConfigureFile, type TuiReviewerSlot, type TuiProviderRow, type TuiSettingsPickerOption, type TuiSettingsPickerState } from "../settings-picker.ts";
import { openTuiStandingNudges } from "../standing-nudges.ts";
import { appendTuiError, appendTuiNotice, type TuiState } from "../state.ts";
import { tuiThemePreferencePath, loadModelPickerPreferences } from "../theme-preference.ts";
import type { TuiRuntime } from "./runtime.ts";
import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

export function openReviewerMenu(rt: TuiRuntime, parent?: TuiSettingsPickerState): void {
    rt.settingsPicker = withTuiPickerParent(
        startTuiReviewerMenu(rt.state.modelSettings?.reviewerDefault),
        parent,
    );
    renderState(rt);
    focusActiveSurface(rt);
}

export function openReviewerPicker(rt: TuiRuntime, 
    slot: TuiReviewerSlot,
    parent?: TuiSettingsPickerState,
): void {
    const reviewer = rt.state.modelSettings?.reviewerDefault;
    rt.settingsPicker = withTuiPickerParent(
        startTuiReviewerPicker(
            slot,
            rt.state.modelSettings?.pooled,
            slot === "primary" ? reviewer?.primary : reviewer?.fallback,
            rt.state.modelSettings?.availableModels,
        ),
        parent,
    );
    renderState(rt);
    focusActiveSurface(rt);
}

export function openModelPicker(rt: TuiRuntime, parent?: TuiSettingsPickerState): void {
    if (parent === undefined) rt.settingsPickerAgent = focusedAgentClient(rt);
    const targetState = focusedAgentState(rt);
    const currentProvider = targetState.modelSettings?.provider;
    const currentModel = targetState.modelSettings?.model;
    const pooled = targetState.modelSettings?.pooled ?? [];
    const currentShortlisted = currentProvider !== undefined
        && currentModel !== undefined
        && pooled.some((entry) =>
            entry.provider === currentProvider
            && entry.model === currentModel
        );
    rt.settingsPicker = withTuiPickerParent(startTuiSettingsPicker(
        "model",
        targetState.modelSettings?.model,
        targetState.modelSettings?.reasoningEffort,
        targetState.approvalMode,
        targetState.modelSettings?.availableModels,
        undefined,
        targetState.modelSettings?.provider,
        undefined,
        pooled,
    ), parent);
    const notice = lastGoodConfigNotice(readLastGoodConfig(rt));
    rt.settingsPicker = {
        ...rt.settingsPicker,
        ...(notice === undefined ? {} : { subtitle: notice }),
        ...modelRequestOptionsFacts(rt),
        assignmentOptions: tuiModelAssignmentOptions(
            currentModelAssignmentRows(rt),
            targetState.modelSettings?.model,
            targetState.modelSettings?.reasoningEffort,
            targetState.modelSettings?.contextLimit,
            focusedContextScope(rt),
        ),
        actionOptions: modelPickerActionOptions(rt, targetState.modelSettings),
        providerCatalogs: providerCatalogsOf(targetState.modelSettings),
        modelCatalogUnavailable: targetState.modelSettings === undefined
            && isHomeClient(focusedAgentClient(rt)),
    };
    if (rt.settingsPicker.tab === "pool" && currentShortlisted === false) {
        rt.settingsPicker = {
            ...switchedModelTab(rt.settingsPicker, "pool"),
            selectedIndex: 0,
        };
    }
    const preferences = loadModelPickerPreferences();
    const favorites = targetState.modelSettings?.pooled;
    rt.settingsPicker = modelBrowse({
        ...rt.settingsPicker,
        tab: initialModelBrowseScope(preferences.scope, (favorites?.length ?? 0) > 0),
        ...(favorites === undefined ? { browsePendingScope: preferences.scope } : {}),
        browseView: preferences.view,
        browseSort: preferences.sort,
    }, "browse");
    requestAgentSettings(rt, focusedAgentClient(rt));
    requestContextScope(rt, focusedAgentClient(rt));
    renderState(rt);
    focusActiveSurface(rt);
}

function focusedContextScope(rt: TuiRuntime): "coordinator" | "global" {
    const agentId = focusedAgentClient(rt).agentId;
    if (agentId === undefined) return "global";
    return rt.contextScopes?.get(agentId) ?? "global";
}

// The session push loses the scope, so the host is asked once per chat and the open
// picker is relabelled when the answer arrives.
function requestContextScope(rt: TuiRuntime, client: ReturnType<typeof focusedAgentClient>): void {
    const agentId = client.agentId;
    const workspace = client.workspace;
    const read = rt.dependencies.readHostModelSettings;
    if (agentId === undefined || workspace === undefined || read === undefined) return;
    void read(workspace, agentId).then((settings) => {
        const scope = settings?.contextScope;
        if (scope === undefined) return;
        const scopes = rt.contextScopes ?? (rt.contextScopes = new Map());
        if (scopes.get(agentId) === scope) return;
        scopes.set(agentId, scope);
        const picker = rt.settingsPicker;
        if (picker?.kind !== "model" || rt.settingsPickerAgent?.agentId !== agentId) return;
        const state = focusedAgentState(rt);
        rt.settingsPicker = {
            ...picker,
            assignmentOptions: tuiModelAssignmentOptions(
                currentModelAssignmentRows(rt),
                state.modelSettings?.model,
                state.modelSettings?.reasoningEffort,
                state.modelSettings?.contextLimit,
                scope,
            ),
        };
        renderState(rt);
    }, () => undefined);
}

export function modelRequestOptionsFacts(rt: TuiRuntime): Pick<
    TuiSettingsPickerState,
    "requestOptionsProviders" | "configuredRequestOptions"
> {
    const config = readLastGoodConfig(rt).config;
    const requestOptionsProviders = Object.fromEntries(
        configuredProviders(config).flatMap((provider) =>
            provider.requestOptions === undefined
                ? []
                : [[provider.id, {
                    providerLabel: provider.label,
                    label: provider.requestOptions.label,
                    explanation: provider.requestOptions.explanation,
                    documentationUrl: provider.requestOptions.documentationUrl,
                }]]
        ),
    );
    return {
        requestOptionsProviders,
        configuredRequestOptions: Object.keys(
            config?.model_request_options ?? {},
        ),
    };
}

export function modelPickerActionOptions(rt: TuiRuntime, 
    settings: TuiState["modelSettings"],
): readonly TuiSettingsPickerOption[] {
    const provider = settings?.provider;
    const model = settings?.model;
    const pooled = settings?.pooled ?? [];
    return tuiModelActionOptions(
        refreshableProvidersOf(rt, 
            settings?.availableModels,
            settings?.refreshableProviders,
        ),
        {
            hasPool: pooled.length > 0,
            ...(provider === undefined || model === undefined
                ? {}
                : {
                    currentModel: {
                        provider,
                        model,
                        shortlisted: isModelShortlisted(rt, 
                            settings,
                            provider,
                            model,
                        ),
                    },
                }),
        },
    );
}

export function isModelShortlisted(rt: TuiRuntime, 
    settings: TuiState["modelSettings"],
    provider: string,
    model: string,
): boolean {
    return settings?.pooled?.some((entry) =>
        entry.provider === provider && entry.model === model
    ) === true;
}

export function refreshableProvidersOf(rt: TuiRuntime, 
    models: readonly {
        readonly provider: string;
        readonly refreshable?: boolean;
    }[] | undefined,
    providers: readonly string[] | undefined,
): readonly string[] {
    if (providers !== undefined) return [...new Set(providers)];
    const named = new Set<string>();
    for (const model of models ?? []) {
        if (model.refreshable === true) {
            named.add(model.provider);
        }
    }
    return [...named].toSorted();
}

export function catalogSizeOf(rt: TuiRuntime, provider: string): number {
    return (rt.state.modelSettings?.availableModels ?? [])
        .filter((entry) => entry.provider === provider)
        .length;
}

export function currentModelAssignmentRows(rt: TuiRuntime): readonly ModelAssignmentRow[] {
    return assignmentRows(readLastGoodConfig(rt).config, { repoRoot: process.cwd() });
}

export function openModelAssignmentPicker(rt: TuiRuntime, 
    assignment: ModelAssignmentId,
    parent?: TuiSettingsPickerState,
    selectedValue?: string,
    query = "",
): void {
    const targetState = focusedAgentState(rt);
    const read = readLastGoodConfig(rt);
    const row = currentModelAssignmentRows(rt).find((entry) => entry.assignment === assignment);
    const parentModel = targetState.modelSettings === undefined
        ? undefined
        : {
            ...(targetState.modelSettings.provider === undefined
                ? {}
                : { provider: targetState.modelSettings.provider }),
            model: targetState.modelSettings.model,
        };
    const started = startTuiModelAssignmentPicker(
        assignment,
        row?.label ?? assignment,
        row?.intent ?? "",
        targetState.modelSettings?.availableModels?.map((entry) => ({ ...entry, available: true, verified: entry.verified === true })),
        row?.declared.map((entry) =>
            `${entry.provider}/${entry.model}`) ?? [],
        row?.allowSelf === true,
        parentModel,
        selectedValue,
        read.config?.verify_model_assignments === true,
        new Set(targetState.modelSettings?.pooled?.map((entry) =>
            `${entry.provider}/${entry.model}`)),
    );
    const notice = lastGoodConfigNotice(read);
    const shown = notice === undefined ? started : { ...started, subtitle: notice };
    rt.settingsPicker = withTuiPickerParent(
        query === "" ? shown : withKeptSearch(shown, query, selectedValue),
        parent,
    );
    renderState(rt);
    focusActiveSurface(rt);
}

// The rebuilt list starts unfiltered; re-apply the search so the user stays where they were.
function withKeptSearch(
    state: TuiSettingsPickerState,
    query: string,
    selectedValue: string | undefined,
): TuiSettingsPickerState {
    const searched = updateTuiSettingsPickerSearch(state, query).state ?? state;
    const index = searched.options.findIndex((option) =>
        option.value === selectedValue);
    return index === -1 ? searched : { ...searched, selectedIndex: index };
}

interface AssignmentPickerOptions {
    readonly keepFavorite?: boolean;
}

export function bindModelAssignmentFromPicker(rt: TuiRuntime, 
    selection: AssignmentEdit,
    options: AssignmentPickerOptions = {},
): string | undefined {
    const files = { repoRoot: process.cwd() };
    const refusal = assignmentRefusal(selection, files);
    if (refusal !== undefined) return refusal;
    let edited: EditedAssignment;
    try {
        edited = writeAssignmentEdit(selection, currentModelAssignmentRows(rt), files);
        requestAgentSettings(rt, focusedAgentClient(rt));
        if (options.keepFavorite !== false && addedModel(selection) !== undefined) {
            keepAssignedModel(rt, selection.provider ?? "", selection.model as string);
        }
    } catch (error) {
        const message = `Could not write the assignment: ${
            error instanceof Error ? error.message : String(error)
        }`;
        rt.state = appendTuiError(rt.state, message);
        return message;
    }
    const label = currentModelAssignmentRows(rt).find((entry) =>
        entry.assignment === selection.assignment)?.label ?? selection.assignment;
    const subagents = selection.assignment === "subagents";
    rt.state = appendTuiNotice(
        rt.state,
        edited.binding === null
            ? `${label} unset. The conversation model is unchanged.`
            : subagents
            ? `Subagent policy updated: ${edited.models.length} assigned, parent fallback ${
                edited.allowSelf ? "on" : "off"
            }.`
            : selection.failsafe === true && selection.model === undefined
            ? `${label} failsafe unset. The conversation model is unchanged.`
            : `${label}${selection.failsafe === true ? " failsafe" : ""} → ${
                selection.reasoningEffort === undefined
                    ? selection.model
                    : `${selection.model} (${selection.reasoningEffort})`
            }. The conversation model is unchanged.`,
        "soft",
    );
    return undefined;
}

export function openAssignAllPicker(rt: TuiRuntime, parent?: TuiSettingsPickerState): void {
    const targetState = focusedAgentState(rt);
    const read = readLastGoodConfig(rt);
    const started = startTuiAssignAllPicker(
        targetState.modelSettings?.availableModels?.map((entry) => ({ ...entry, available: true, verified: entry.verified === true })),
        read.config?.verify_model_assignments === true,
    );
    const notice = lastGoodConfigNotice(read);
    rt.settingsPicker = withTuiPickerParent(notice === undefined ? started : { ...started, subtitle: notice }, parent);
    renderState(rt);
    focusActiveSurface(rt);
}

// Each default is its own config write, so a failure part way leaves the earlier ones written.
export function bindModelToAllAssignments(rt: TuiRuntime, provider: string, model: string): string | undefined {
    const files = { repoRoot: process.cwd() };
    const refusal = modelRefusal(provider, model, files);
    if (refusal !== undefined) return refusal;
    const result = assignModelToAll(provider, model, currentModelAssignmentRows(rt), files);
    if (result.failure !== undefined) {
        rt.state = appendTuiError(rt.state, result.failure);
        if (result.assigned.length > 0) {
            requestAgentSettings(rt, focusedAgentClient(rt));
            keepAssignedModel(rt, provider, model);
        }
        return result.failure;
    }
    requestAgentSettings(rt, focusedAgentClient(rt));
    keepAssignedModel(rt, provider, model);
    showModeToast(rt, `${model} assigned to all ${result.assigned.length} defaults`);
    return undefined;
}

// Subagents only run models in the pool, and an agent can run on any slot, so assigning a model favorites it.
function keepAssignedModel(rt: TuiRuntime, provider: string, model: string): void {
    if (!needsFavorite(provider, model, { repoRoot: process.cwd() })) return;
    rt.state = appendTuiNotice(rt.state, `Adding ${model} to favorites so subagents can use it.`, "soft");
    runModelOperation(rt, { operation: "keep", models: [{ provider, model }] }, (feedback) => {
        if (feedback.status !== "error") return;
        rt.state = appendTuiError(
            rt.state,
            `${model} is assigned but not in your favorites, so subagents cannot use it yet: ${feedback.message}`,
        );
        renderState(rt);
    });
}

export function configureDisplayPath(rt: TuiRuntime, path: string): string {
    const home = homedir();
    const prefix = home.endsWith("/") ? home : `${home}/`;
    return path.startsWith(prefix) ? `~/${path.slice(prefix.length)}` : path;
}

export function configureFiles(rt: TuiRuntime): readonly TuiConfigureFile[] {
    const homeConfig = veraConfigPath();
    const files: TuiConfigureFile[] = [{
        label: "Home config",
        path: homeConfig,
        displayPath: configureDisplayPath(rt, homeConfig),
        scope: "Home",
        createIfMissing: true,
    }];
    const tuiPreferences = tuiThemePreferencePath();
    if (existsSync(tuiPreferences)) {
        files.push({
            label: "TUI preferences",
            path: tuiPreferences,
            displayPath: configureDisplayPath(rt, tuiPreferences),
            scope: "Home",
            createIfMissing: false,
        });
    }
    const workspace = focusedAgentClient(rt).workspace;
    if (workspace !== undefined) {
        const repoConfig = join(workspace, ".vera", "config.json");
        if (existsSync(repoConfig)) {
            files.push({
                label: "Repo config",
                path: repoConfig,
                displayPath: ".vera/config.json",
                scope: "Repo",
                createIfMissing: false,
            });
        }
    }
    return files;
}

export function openConfigurePicker(rt: TuiRuntime): void {
    rt.settingsPickerAgent = focusedAgentClient(rt);
    rt.settingsPicker = startTuiConfigurePicker(configureFiles(rt));
    rt.composer.blur();
    renderState(rt);
    focusActiveSurface(rt);
}

export async function openConfigureEditor(rt: TuiRuntime, file: TuiConfigureFile): Promise<void> {
    if (!file.createIfMissing && !existsSync(file.path)) {
        rt.state = appendTuiError(
            rt.state,
            `${file.label} is no longer available: ${file.displayPath}`,
        );
        renderState(rt);
        focusActiveSurface(rt);
        return;
    }
    rt.renderer.suspend();
    try {
        if (rt.dependencies.openConfigurationFile !== undefined) {
            await rt.dependencies.openConfigurationFile(file.path);
        } else if (
            file.path === veraConfigPath()
            && rt.dependencies.openConfigure !== undefined
        ) {
            await rt.dependencies.openConfigure();
        } else {
            await openFileInEditor(file.path);
        }
        rt.state = appendTuiNotice(
            rt.state,
            `${file.label} editor closed: ${file.displayPath}`,
        );
    } catch (error) {
        rt.state = appendTuiError(
            rt.state,
            `Could not open ${file.label.toLowerCase()}: ${
                error instanceof Error ? error.message : String(error)
            }`,
        );
    } finally {
        rt.renderer.resume();
        renderState(rt);
        focusActiveSurface(rt);
    }
}

export function modelLevelFacts(rt: TuiRuntime, 
    provider: string | undefined,
    model: string | undefined,
    source: TuiState = focusedAgentState(rt),
): {
    readonly levels: readonly ReasoningLevel[];
    readonly defaultLevel?: ReasoningLevelId;
} | undefined {
    if (model === undefined) return undefined;
    return levelsForModel(
        provider,
        model,
        source.modelSettings?.pooled ?? [],
        source.modelSettings?.availableModels ?? [],
    );
}

export function currentModelLevels(rt: TuiRuntime): readonly ReasoningLevel[] {
    const targetState = focusedAgentState(rt);
    return modelLevelFacts(rt, 
        targetState.modelSettings?.provider,
        targetState.modelSettings?.model,
        targetState,
    )?.levels ?? [];
}

export function noReasoningEffortSettingNotice(rt: TuiRuntime): string {
    const targetState = focusedAgentState(rt);
    return `${
        targetState.modelSettings === undefined
            ? "this model"
            : `${targetState.modelSettings.provider}/${targetState.modelSettings.model}`
    } has no reasoning effort setting`;
}

export function openReasoningPicker(rt: TuiRuntime, parent?: TuiSettingsPickerState): void {
    if (parent === undefined) rt.settingsPickerAgent = focusedAgentClient(rt);
    const targetState = focusedAgentState(rt);
    const levels = currentModelLevels(rt);
    if (levels.length === 0) {
        rt.state = appendTuiNotice(
            rt.state,
            noReasoningEffortSettingNotice(rt),
        );
        renderState(rt);
        return;
    }
    const current = modelLevelFacts(rt, 
        targetState.modelSettings?.provider,
        targetState.modelSettings?.model,
        targetState,
    );
    rt.settingsPicker = withTuiPickerParent(startTuiReasoningPicker(
        levels,
        current?.defaultLevel,
        targetState.modelSettings?.reasoningEffort,
    ), parent);
    renderState(rt);
    focusActiveSurface(rt);
}

export function openPermissionsPicker(rt: TuiRuntime, parent?: TuiSettingsPickerState): void {
    if (parent === undefined) rt.settingsPickerAgent = focusedAgentClient(rt);
    const targetState = focusedAgentState(rt);
    if (targetState.permissionInspection !== undefined) {
        const notice = renderPermissionInspection(
            targetState.permissionInspection,
        );
        if (rt.sidebar.isFocused() && rt.hostedSidebar.pane !== undefined) {
            rt.hostedSidebar.pane.state.state = appendTuiNotice(
                rt.hostedSidebar.pane.state.state,
                notice,
            );
            renderSidebarAgent(rt, rt.hostedSidebar.pane);
        } else {
            rt.state = appendTuiNotice(rt.state, notice);
        }
    }
    rt.settingsPicker = withTuiPickerParent(startTuiSettingsPicker(
        "permissions",
        targetState.modelSettings?.model,
        targetState.modelSettings?.reasoningEffort,
        targetState.approvalMode,
        targetState.modelSettings?.availableModels,
        undefined,
        undefined,
        targetState.permissionInspection?.availableModes,
    ), parent);
    renderState(rt);
    focusActiveSurface(rt);
}

export function openThemePicker(rt: TuiRuntime, parent?: TuiSettingsPickerState): void {
    for (const problem of reloadTuiThemeCatalog().problems) {
        rt.state = appendTuiError(rt.state, problem);
    }
    rt.settingsPicker = withTuiPickerParent(startTuiSettingsPicker(
        "theme",
        rt.state.modelSettings?.model,
        rt.state.modelSettings?.reasoningEffort,
        rt.state.approvalMode,
        rt.state.modelSettings?.availableModels,
        rt.themeName,
    ), parent);
    renderState(rt);
    focusActiveSurface(rt);
}

export function openPreferencesList(rt: TuiRuntime, parent?: TuiSettingsPickerState): void {
    rt.preferencesList = startTuiPreferencesList(rt.state.permissionInspection);
    rt.preferencesListParent = parent;
    sendCommand(rt, { type: "get_permissions", requestId: randomUUID() });
    rt.composer.blur();
    focusActiveSurface(rt);
    renderState(rt);
}

export function openStandingNudges(rt: TuiRuntime): void {
    adoptStandingNudgesState(rt, 
        openTuiStandingNudges(
            rt.standingNudgesProfileDirectory,
            focusedAgentClient(rt).workspace ?? "",
        ),
    );
    rt.composer.blur();
    renderState(rt);
    focusActiveSurface(rt);
}

export function providerHasCredential(rt: TuiRuntime, provider: Parameters<typeof isProviderConnected>[0]): boolean {
    try {
        return isProviderConnected(provider, { authStorage: rt.authStorage });
    } catch {
        return false;
    }
}

export function openProviderEditForm(rt: TuiRuntime, 
    provider: string,
    parent?: TuiSettingsPickerState,
): void {
    const declaration = loadOptionalVeraConfig()?.providers?.[provider];
    if (declaration === undefined) {
        return;
    }
    let apiKey: string | undefined;
    try {
        const stored = rt.authStorage.getCredential(provider);
        apiKey = stored?.type === "api_key" ? stored.key : undefined;
    } catch {
        apiKey = undefined;
    }
    rt.providerForm = startTuiProviderForm(parent, {
        id: provider,
        baseUrl: declaration.base_url,
        protocol: declaration.protocol,
        credential: declaration.credential,
        ...(apiKey === undefined ? {} : { apiKey }),
    });
    rt.settingsPicker = undefined;
    rt.composer.blur();
    renderState(rt);
    focusActiveSurface(rt);
}

export function onboardingInput(
    rt: TuiRuntime,
    config = loadOptionalVeraConfig(),
): OnboardingInput {
    return {
        providers: setupProviders(config),
        pool: loadPoolFile({ repoRoot: process.cwd() }).merged,
        ...(config === undefined ? {} : { config }),
        authStorage: rt.authStorage,
    };
}

/** Home is built before the runtime credential store is assigned. */
export function homeNeedsProvider(rt: TuiRuntime): boolean {
    try {
        return providerSetupRequired(loadOptionalVeraConfig(), {
            authStorage: rt.authStorage ?? rt.dependencies.authStorage ?? createAuthStorage(),
            poolPath: userPoolFilePath(),
        });
    } catch {
        return false;
    }
}

/** The rows the provider screen shows. Pure, so the one thing that matters here can be tested: every provider is offered, whether or not it has answered yet. */
export function providerPickerRows(
    providers: readonly ProviderDescriptor[],
    answers: OnboardingInput,
    facts: {
        readonly connected: ReadonlySet<string>;
        readonly declared: ReadonlySet<string>;
        readonly refreshable: (provider: ProviderDescriptor) => boolean;
        readonly hasCredential: (provider: ProviderDescriptor) => boolean;
        readonly isConnected: (provider: ProviderDescriptor) => boolean;
        readonly enabled: (provider: ProviderDescriptor) => boolean;
        readonly catalog: (id: string) => { readonly fetched_at?: string; readonly models: readonly unknown[] };
    },
): readonly TuiProviderRow[] {
    return providers.map((provider) => {
        const snapshot = facts.catalog(provider.id);
        const answerLabel = snapshot.fetched_at === undefined
            ? providerAnswerLabel(provider, answers) : "connected";
        // Catalog state is only news about a provider that is connected. On one
        // that is not, it is the same sentence on every row.
        const catalogHint = facts.connected.has(provider.id)
            ? (snapshot.fetched_at === undefined
                ? " \u00b7 catalog never refreshed"
                : ` \u00b7 catalog read: ${snapshot.models.length} models`)
            : "";
        return {
            id: provider.id,
            label: provider.label,
            group: tuiProviderGroup(
                provider.access,
                facts.declared.has(provider.id),
            ),
            hint: `${provider.custom || provider.endpointOverridden ? provider.baseUrl : provider.hint ?? provider.baseUrl ?? ""}${catalogHint}`,
            hasCredential: facts.hasCredential(provider),
            connected: facts.isConnected(provider),
            enabled: facts.enabled(provider),
            ...(answerLabel === undefined ? {} : { answerState: answerLabel }),
            ...(facts.refreshable(provider) ? { refreshable: true } : {}),
            ...(facts.declared.has(provider.id) ? { declared: true } : {}),
            ...(provider.fixedEndpoint === true ? {} : { endpointEditable: true }),
            ...(provider.localRuntime === undefined ? {} : { localRuntime: true }),
        };
    });
}

export function openProviderPicker(rt: TuiRuntime,
    parent?: TuiSettingsPickerState,
    options: { readonly selected?: string; readonly subtitle?: string } = {},
): void {
    showProviderPicker(rt, parent, options);
    const list = rt.dependencies.listProviders;
    if (list === undefined) return;
    const opened = rt.settingsPicker;
    void list().then((statuses) => {
        const current = rt.settingsPicker;
        if (current === undefined || current.kind !== "provider" || opened?.kind !== "provider" || current.parent !== opened.parent) return;
        const selected = current.options[current.selectedIndex]?.value;
        showProviderPicker(rt, parent, { ...options, selected }, statuses, false);
        const refreshed = rt.settingsPicker;
        if (refreshed?.kind !== "provider") return;
        const searched = updateTuiSettingsPickerSearch(refreshed, current.query, current.queryCursor).state!;
        rt.settingsPicker = { ...searched, selectedIndex: Math.max(0, searched.options.findIndex((row) => row.value === selected)) };
        renderState(rt);
    }).catch(() => {});
}

function showProviderPicker(rt: TuiRuntime,
    parent?: TuiSettingsPickerState,
    options: {
        readonly selected?: string;
        readonly subtitle?: string;
    } = {},
    statuses?: readonly ProviderSignInStatus[],
    focus = true,
): void {
    const read = readLastGoodConfig(rt);
    const config = read.config;
    const connected = statuses === undefined
        ? new Set(connectedProviderCatalogs(config, { authStorage: rt.authStorage }).map((row) => row.id))
        : new Set(statuses.filter((row) => row.catalog_connected).map((row) => row.id));
    const declared = new Set(Object.keys(config?.providers ?? {}));
    const available = setupProviders(config).filter((provider) => statuses === undefined || statuses.some((row) => row.id === provider.id));
    const hasLocalRuntime = available.some((provider) => provider.localRuntime !== undefined);
    const rows = providerPickerRows(
        available,
        onboardingInput(rt, config),
        {
            connected,
            declared,
            refreshable: (provider) => isRefreshableProvider(provider.id, config) || provider.protocol === "anthropic-messages",
            hasCredential: (provider) => statuses === undefined ? providerHasCredential(rt, provider)
                : statuses.some((row) => row.id === provider.id && row.connected_by !== undefined && row.connected_by !== "none"),
            isConnected: (provider) => statuses === undefined ? providerHasCredential(rt, provider)
                : statuses.some((row) => row.id === provider.id && row.connected),
            enabled: (provider) => statuses === undefined
                ? providerEnabled(config, provider.id)
                : statuses.find((row) => row.id === provider.id)?.enabled !== false,
            catalog: (id) => readProviderCatalogSnapshot(id),
        },
    );
    const shownRows = rows.map((row) => rt.connectingProviders.has(row.id) ? { ...row, signingIn: true } : row);
    rt.settingsPicker = withTuiPickerParent(
        startTuiProviderPicker(
            shownRows,
            {
                ...options,
                subtitle: lastGoodConfigNotice(read) ?? options.subtitle ?? (connected.size ? undefined : "No provider connected. Choose one below, or add an endpoint of your own."),
                ...(!hasLocalRuntime || rt.localRuntime === undefined
                    ? {}
                    : { localRuntime: rt.localRuntime }),
            },
        ),
        parent,
    );
    if (focus) {
        rt.composer.blur();
        renderState(rt);
        focusActiveSurface(rt);
        if (hasLocalRuntime) void refreshLocalRuntimeStatus(rt);
    }
}

export function refreshProviderPicker(rt: TuiRuntime, notice?: string): void {
    const previous = rt.settingsPicker;
    if (previous?.kind !== "provider") return;
    const selected = previous.options[previous.selectedIndex]?.value;
    openProviderPicker(rt, previous.parent, {
        selected,
        ...(notice === undefined ? {} : { subtitle: notice }),
    });
    const current = rt.settingsPicker;
    if (current?.kind !== "provider") return;
    const searched = updateTuiSettingsPickerSearch(current, previous.query, previous.queryCursor).state!;
    rt.settingsPicker = { ...searched, selectedIndex: Math.max(0, searched.options.findIndex((row) => row.value === selected)) };
}

/** Opens whatever the provider needs to be usable, and says which credential it asked for. A caller walking the gates reads `none` as the key step being already done, and `install` as a gate that is still open. */
export function connectProvider(rt: TuiRuntime, 
    providerId: string,
    pane: TuiSettingsPickerState | undefined,
): "key" | "none" | "sign_in" | "install" | undefined {
    const provider = setupProviders(loadOptionalVeraConfig())
        .find((row) => row.id === providerId);
    if (provider === undefined) {
        return undefined;
    }
    if (
        provider.credential === "api_key"
        || provider.credential === "api_key_optional"
    ) {
        rt.secretPrompt = startTuiSecretPrompt(provider, pane);
        rt.settingsPicker = undefined;
        rt.composer.blur();
        renderState(rt);
        focusActiveSurface(rt);
        return "key";
    }
    rt.settingsPicker = undefined;
    closeSettingsPickerSurface(rt);
    // What this provider needs is a binary, not a credential, and saying it
    // needs nothing is wrong whenever the binary is not on the machine.
    if (provider.localRuntime !== undefined) {
        return "install";
    }
    if (provider.credential === "none") {
        rt.state = appendTuiNotice(
            rt.state,
            `${provider.label} needs no credentials${
                provider.envVar === undefined
                    ? ""
                    : `, point it elsewhere with ${provider.envVar}`
            }`,
            "soft",
        );
        renderState(rt);
        return "none";
    }
    if (rt.connectingProviders.has(provider.id)) {
        return "sign_in";
    }
    rt.connectingProviders.add(provider.id);
    // The list stays open so the row itself reports the sign-in when the user comes back.
    const list = pane?.kind === "provider_actions" ? pane.parent : pane;
    if (list?.kind === "provider") {
        rt.settingsPicker = list;
        refreshProviderPicker(rt);
    }
    showModeToast(rt, `Signing in to ${provider.label} in your browser…`);
    let linkShown = false;
    const showSignInLink = (url: string): void => {
        if (linkShown) return;
        linkShown = true;
        rt.state = appendTuiNotice(
            rt.state,
            `Sign in to ${provider.label} here: ${url}`,
            "soft",
        );
        renderState(rt);
    };
    void (rt.dependencies.loginProvider ?? ((providerId: string, onBrowserUnavailable: (url: string) => void, onAuthorizationUrl: (url: string) => void) => defaultLoginProvider(rt, providerId, onBrowserUnavailable, onAuthorizationUrl)))(
        provider.id,
        showSignInLink,
        showSignInLink,
    ).then(() => {
        rt.connectingProviders.delete(provider.id);
        refreshProviderPicker(rt);
        showModeToast(rt, `Signed in to ${provider.label}`);
        // The credential alone changes no list: the host only learns the
        // provider's models when it is asked to read them again.
        requestCatalogRefresh(rt, provider.id);
    }, (error: unknown) => {
        rt.connectingProviders.delete(provider.id);
        refreshProviderPicker(rt);
        rt.state = appendTuiError(
            rt.state,
            `could not connect to ${provider.label}: ${
                error instanceof Error ? error.message : String(error)
            }`,
        );
        renderState(rt);
    });
    return "sign_in";
}
