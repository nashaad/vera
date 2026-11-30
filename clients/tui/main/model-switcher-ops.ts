import { randomUUID } from "node:crypto";
import { catalogRefreshNotice } from "../../shared/catalog-freshness.ts";
import { providerCatalogsOf } from "../../../src/host/model-catalog-settings.ts";
import { findConfiguredProvider } from "../../../src/providers/registry.ts";
import { isHomeClient } from "../home-client.ts";
import { modelSwitchCommand } from "../model-switch-command.ts";
import {
    loadSwitcherScopePreference,
    saveSwitcherScopePreference,
} from "../model-switcher-preferences.ts";
import {
    modelSwitcherKey,
    refreshedTuiModelSwitcher,
    startTuiModelSwitcher,
    switcherScope,
    toggleTuiModelSwitcherScope,
    type TuiModelSwitcherPending,
    type TuiModelSwitcherRow,
} from "../model-switcher.ts";
import { requestPoolAdmission, showStatusNotice } from "../main.ts";
import { focusedAgentClient, focusedAgentState } from "./agents-dials.ts";
import { requestAgentSettings } from "./diagnostics-ops.ts";
import { sendCommand } from "./extension-bridge.ts";
import { focusActiveSurface } from "./focus-switch.ts";
import { lastGoodConfigNotice, readLastGoodConfig } from "./last-good-config.ts";
import { modelLevelFacts, openModelPicker, openProviderPicker } from "./model-pickers.ts";
import { runModelOperation } from "./model-operations.ts";
import { renderState } from "./render-state.ts";
import { beginCreateSessionKeepingTyping, currentDraft } from "./session-ops.ts";
import { startTuiReasoningPicker } from "../settings-picker.ts";
import type { TuiRuntime } from "./runtime.ts";
import type { TuiState } from "../state.ts";

/**
 * The rows the switcher lists: every connected model, favorites and recents
 * first. Reduction-hidden entries stay out unless they are favorites; an old
 * model the user saved is still theirs to pick.
 */
export function modelSwitcherRows(rt: TuiRuntime): readonly TuiModelSwitcherRow[] {
    const settings = focusedAgentState(rt).modelSettings;
    const pooled = settings?.pooled ?? [];
    const favorites = new Set(pooled.map(modelSwitcherKey));
    const efforts = lastEfforts(focusedAgentState(rt));
    const config = readLastGoodConfig(rt).config;
    const models = settings?.availableModels ?? [];
    const current = settings?.provider === undefined || settings.model === undefined
        ? undefined
        : `${settings.provider}/${settings.model}`;
    const kept = models.filter((model) => model.hiddenByDefault === undefined
        || favorites.has(`${model.provider}/${model.model}`)
        || `${model.provider}/${model.model}` === current);
    const toRow = (model: (typeof models)[number]): TuiModelSwitcherRow => {
        const key = `${model.provider}/${model.model}`;
        const effort = efforts.get(key);
        return {
            provider: model.provider,
            model: model.model,
            label: model.label,
            ...(model.identity === undefined ? {} : { identity: model.identity }),
            providerLabel: findConfiguredProvider(model.provider, config)?.label
                ?? model.provider,
            ...(favorites.has(key) ? { favorite: true } : {}),
            ...(model.verificationError === undefined ? {} : { unavailable: true }),
            ...(effort === undefined ? {} : { effort }),
        };
    };
    const rows = kept.map(toRow);
    // A dropped favorite is not a choice; the one that is running keeps its row, marked unavailable.
    if (current === undefined) return rows;
    const running = pooled.find((entry) => modelSwitcherKey(entry) === current);
    if (running !== undefined && !rows.some((entry) => modelSwitcherKey(entry) === current)) {
        const effort = efforts.get(current);
        rows.push({
            provider: running.provider,
            model: running.model,
            label: running.displayName ?? running.poolName ?? running.label,
            providerLabel: findConfiguredProvider(running.provider, config)?.label
                ?? running.provider,
            favorite: true,
            unavailable: true,
            ...(effort === undefined ? {} : { effort }),
        });
    }
    return rows;
}

/** Most recent first, one entry per model. */
function lastEfforts(state: TuiState): ReadonlyMap<string, string> {
    const efforts = new Map<string, string>();
    for (const { settings } of state.modelSettingsHistory ?? []) {
        if (settings.provider === undefined) continue;
        const key = `${settings.provider}/${settings.model}`;
        if (efforts.has(key) || settings.reasoningEffort === undefined) continue;
        efforts.set(key, settings.reasoningEffort);
    }
    return efforts;
}

function switcherRecents(rt: TuiRuntime): readonly string[] {
    const seen: string[] = [];
    const history = [...focusedAgentState(rt).modelSettingsHistory ?? []].reverse();
    for (const { settings } of history) {
        if (settings.provider === undefined) continue;
        const key = `${settings.provider}/${settings.model}`;
        if (!seen.includes(key)) seen.push(key);
    }
    return seen;
}

function currentKey(rt: TuiRuntime): string | undefined {
    const settings = focusedAgentState(rt).modelSettings;
    if (settings?.provider === undefined || settings.model === undefined) {
        return undefined;
    }
    return `${settings.provider}/${settings.model}`;
}

function persistModelSwitcherScope(
    rt: TuiRuntime,
    scope: ReturnType<typeof switcherScope>,
): void {
    try {
        saveSwitcherScopePreference(scope);
    } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        showStatusNotice(rt, `Could not save model picker preferences: ${message}`);
    }
}

export function openModelSwitcher(rt: TuiRuntime): void {
    rt.settingsPickerAgent = focusedAgentClient(rt);
    const current = currentKey(rt);
    const notice = lastGoodConfigNotice(readLastGoodConfig(rt));
    rt.modelSwitcher = startTuiModelSwitcher(modelSwitcherRows(rt), {
        ...(current === undefined ? {} : { current }),
        ...(notice === undefined ? {} : { notice }),
        recents: switcherRecents(rt),
        scope: loadSwitcherScopePreference(),
    });
    rt.modelSwitcher = { ...rt.modelSwitcher, catalogNotice: switcherCatalogNotice(rt) };
    rt.modelSwitcherView.onScopeChange = (scope) => {
        persistModelSwitcherScope(rt, scope);
    };
    rt.modelSwitcherView.onScope = () => {
        const state = rt.modelSwitcher;
        if (state === undefined) return;
        const next = toggleTuiModelSwitcherScope(state);
        rt.modelSwitcher = next;
        persistModelSwitcherScope(rt, switcherScope(next));
        renderState(rt);
        focusActiveSurface(rt);
    };
    requestAgentSettings(rt, focusedAgentClient(rt));
    requestModelSettingsHistory(rt);
    renderState(rt);
    focusActiveSurface(rt);
}

/** The recents the switcher lists come from the session's own history. */
function requestModelSettingsHistory(rt: TuiRuntime): void {
    void focusedAgentClient(rt).send({
        type: "get_session_model_settings_history",
        requestId: randomUUID(),
    }).catch(() => {});
}

export function closeModelSwitcher(rt: TuiRuntime): void {
    rt.modelSwitcher = undefined;
    rt.modelSwitcherView.surface.visible = false;
    renderState(rt);
    focusActiveSurface(rt);
}

/** Keeps an open switcher current when the pool or the catalog changes underneath it. */
export function refreshModelSwitcher(
    rt: TuiRuntime,
    notice?: string,
    pending?: TuiModelSwitcherPending,
): void {
    if (rt.modelSwitcher === undefined) return;
    const refreshed = refreshedTuiModelSwitcher(
        rt.modelSwitcher,
        modelSwitcherRows(rt),
        switcherRecents(rt),
        notice,
        pending,
    );
    // A favorite notice shares the line, so the config notice comes back once it settles.
    const fallback = refreshed.notice === undefined ? lastGoodConfigNotice(readLastGoodConfig(rt)) : undefined;
    rt.modelSwitcher = {
        ...refreshed,
        ...(fallback === undefined ? {} : { notice: fallback }),
        catalogNotice: switcherCatalogNotice(rt),
    };
}

function switcherCatalogNotice(rt: TuiRuntime): string | undefined {
    const settings = focusedAgentState(rt).modelSettings;
    return catalogRefreshNotice(providerCatalogsOf(settings), settings?.refreshableProviders);
}

export function toggleModelSwitcherFavorite(
    rt: TuiRuntime,
    row: TuiModelSwitcherRow,
): void {
    const favorite = row.favorite !== true;
    refreshModelSwitcher(
        rt,
        favorite
            ? `Adding ${row.label} to favorites…`
            : `Removing ${row.label} from favorites…`,
        { key: modelSwitcherKey(row), favorite },
    );
    if (favorite && !isHomeClient(focusedAgentClient(rt))) {
        requestPoolAdmission(rt, row.provider, row.model);
        renderState(rt);
        return;
    }
    runModelOperation(rt, {
        operation: favorite ? "keep" : "unkeep",
        models: [{ provider: row.provider, model: row.model }],
    }, (feedback) => {
        refreshModelSwitcher(
            rt,
            feedback.status === "error" ? feedback.message : undefined,
        );
        renderState(rt);
    });
    renderState(rt);
}

export function switcherNeedsProviders(rt: TuiRuntime): void {
    closeModelSwitcher(rt);
    openProviderPicker(rt);
}

/** The switcher hands off to the browse page, which is what `/models` opens. */
export function openBrowseFromSwitcher(rt: TuiRuntime): void {
    closeModelSwitcher(rt);
    openModelPicker(rt);
    if (rt.settingsPicker?.kind === "model") {
        rt.settingsPicker = { ...rt.settingsPicker, returnToSwitcher: true };
    }
    rt.composer.blur();
    renderState(rt);
    focusActiveSurface(rt);
}

export function applyModelSwitcherSelection(
    rt: TuiRuntime,
    row: TuiModelSwitcherRow,
): void {
    const levels = modelLevelFacts(rt, row.provider, row.model);
    const carriedEffort = rt.state.modelSettings?.reasoningEffort;
    if (levels !== undefined && levels.levels.length > 0) {
        rt.modelSwitcher = undefined;
        rt.modelSwitcherView.surface.visible = false;
        rt.settingsPicker = startTuiReasoningPicker(
            levels.levels,
            levels.defaultLevel,
            carriedEffort,
            { provider: row.provider, model: row.model },
        );
        rt.composer.blur();
        renderState(rt);
        focusActiveSurface(rt);
        return;
    }
    closeModelSwitcher(rt);
    applyModelSwitch(rt, { provider: row.provider, model: row.model });
}

export function applyModelSwitch(
    rt: TuiRuntime,
    choice: {
        readonly provider: string;
        readonly model: string;
        readonly reasoningEffort?: string;
    },
): void {
    const target = rt.settingsPickerAgent ?? focusedAgentClient(rt);
    const apply = () => {
        const client = isHomeClient(target) ? focusedAgentClient(rt) : target;
        void client.send(modelSwitchCommand(choice)).catch((error: unknown) => {
            showStatusNotice(rt, String(error));
            renderState(rt);
        });
        const chosen = choice.reasoningEffort === undefined
            ? choice.model
            : `${choice.model} (${choice.reasoningEffort})`;
        showStatusNotice(rt, `${chosen}. Applies to the next request.`);
        renderState(rt);
    };
    if (isHomeClient(target)) {
        beginCreateSessionKeepingTyping(rt, currentDraft(rt), apply);
    } else apply();
}
