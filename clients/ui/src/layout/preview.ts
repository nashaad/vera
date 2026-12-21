import { ROUTE_PANE_KIND } from "../pages/pane-route.ts";
import { sameTask } from "../pages/routes.ts";
import { kindIsShown } from "./content.ts";
import type { LayoutState, LocationState, PaneTab, PreviewState, RegistrySnapshot } from "./model.ts";
import { dropTabs, markActive, nextTabId } from "./tabs.ts";

// What the right pane was before the first preview. It is copied once and kept for the whole run of
// previews, however many tasks are shown in between.
interface PreviewOrigin {
    readonly previousActive?: string;
    readonly previousVisible: boolean;
    readonly previousSize: number;
}

// A kept tab was open before the preview, so it is a normal tab and not a preview tab.
export function isPreviewTab(state: LayoutState, tabId: string): boolean {
    const preview = state.preview;
    return preview !== undefined && preview.kept !== true && preview.tab === tabId;
}

export function previewedTaskId(state: LayoutState): string | undefined {
    const preview = state.preview;
    if (preview === undefined) return undefined;
    const tab = state.panes.rightPane.tabs.find((candidate) => candidate.id === preview.tab);
    return tab?.route?.kind === "arcTask" ? tab.route.taskId : undefined;
}

function originOf(state: LayoutState): PreviewOrigin {
    const active = state.panes.rightPane.active;
    const rightPane = state.locations.rightPane;
    return {
        ...(active === undefined ? {} : { previousActive: active }),
        previousVisible: rightPane.visible,
        previousSize: rightPane.size,
    };
}

function originOfPreview(preview: PreviewState): PreviewOrigin {
    const { tab: _tab, kept: _kept, ...origin } = preview;
    return origin;
}

// The origin from the first preview of this run, or the pane as it is now when no preview is open.
function recordedOrigin(state: LayoutState): PreviewOrigin {
    return state.preview === undefined ? originOf(state) : originOfPreview(state.preview);
}

function withoutPreview(state: LayoutState): LayoutState {
    const { preview: _preview, ...rest } = state;
    return rest;
}

// Drops the preview's own tab and its record. A kept tab stays, only the record goes.
function removePreviewTab(state: LayoutState, preview: PreviewState): LayoutState {
    if (preview.kept === true) return withoutPreview(state);
    return withoutPreview(dropTabs(state, (tab) => tab.id === preview.tab));
}

function withRightPane(state: LayoutState, change: Partial<LocationState>): LayoutState {
    return { ...state, locations: { ...state.locations, rightPane: { ...state.locations.rightPane, ...change } } };
}

function restoreActive(state: LayoutState, origin: PreviewOrigin): LayoutState {
    const previous = origin.previousActive;
    const pane = state.panes.rightPane;
    if (previous === undefined || !pane.tabs.some((tab) => tab.id === previous)) return state;
    return { ...state, panes: { ...state.panes, rightPane: { ...pane, active: previous } } };
}

// The pane as it was before the preview, for a state where the preview tab is already gone.
function restoreOrigin(state: LayoutState, origin: PreviewOrigin): LayoutState {
    return withRightPane(restoreActive(state, origin), { visible: origin.previousVisible, size: origin.previousSize });
}

function taskTab(id: string, taskId: string): PaneTab {
    return { id, container: ROUTE_PANE_KIND, route: { kind: "arcTask", taskId } };
}

// A right-pane tab that is not the preview's own and already shows the task.
function permanentTabFor(state: LayoutState, taskId: string): PaneTab | undefined {
    const ownTab = state.preview?.tab;
    return state.panes.rightPane.tabs.find((tab) => tab.id !== ownTab
        && tab.route?.kind === "arcTask" && sameTask(tab.route.taskId, taskId));
}

// The preview tab keeps its id and place; only its route changes, so the page is not rebuilt.
function replacePreviewTab(state: LayoutState, preview: PreviewState, taskId: string): LayoutState {
    const pane = state.panes.rightPane;
    const tabs = pane.tabs.map((tab) => (tab.id === preview.tab ? taskTab(tab.id, taskId) : tab));
    return markActive({ ...state, panes: { ...state.panes, rightPane: { ...pane, tabs } } }, "rightPane", preview.tab);
}

function addPreviewTab(state: LayoutState, taskId: string): LayoutState {
    const origin = recordedOrigin(state);
    const cleared = state.preview === undefined ? state : removePreviewTab(state, state.preview);
    const fresh = nextTabId(cleared);
    const pane = cleared.panes.rightPane;
    const withTab: LayoutState = {
        ...cleared,
        panes: { ...cleared.panes, rightPane: { ...pane, tabs: [...pane.tabs, taskTab(fresh.id, taskId)] } },
        tabSeq: fresh.seq,
        preview: { ...origin, tab: fresh.id },
    };
    return markActive(withTab, "rightPane", fresh.id);
}

// Selects a tab that already shows the task. It stays when the preview ends.
function selectPermanentTab(state: LayoutState, tab: PaneTab): LayoutState {
    const origin = recordedOrigin(state);
    const cleared = state.preview === undefined ? state : removePreviewTab(state, state.preview);
    return markActive({ ...cleared, preview: { ...origin, tab: tab.id, kept: true } }, "rightPane", tab.id);
}

// Shows a task in the right pane. A permanent tab with the task is selected; otherwise the preview tab is reused.
export function previewTask(state: LayoutState, registry: RegistrySnapshot, taskId: string): LayoutState {
    const shown = previewedTaskId(state);
    if (shown !== undefined && sameTask(shown, taskId)) return state;
    if (!kindIsShown(state, registry, ROUTE_PANE_KIND)) return state;
    const permanent = permanentTabFor(state, taskId);
    if (permanent !== undefined) return selectPermanentTab(state, permanent);
    const preview = state.preview;
    if (preview !== undefined && preview.kept !== true && state.panes.rightPane.tabs.some((tab) => tab.id === preview.tab)) {
        return replacePreviewTab(state, preview, taskId);
    }
    return addPreviewTab(state, taskId);
}

// Puts the right pane back as it was. A kept tab stays open.
export function endPreview(state: LayoutState): LayoutState {
    const preview = state.preview;
    if (preview === undefined) return state;
    return restoreOrigin(removePreviewTab(state, preview), preview);
}

// Runs after every change. Ends the preview when the person has moved on from it.
export function settlePreview(state: LayoutState): LayoutState {
    const preview = state.preview;
    if (preview === undefined) return state;
    const pane = state.panes.rightPane;
    // Moved to the center or closed: the pane comes back whole.
    if (!pane.tabs.some((tab) => tab.id === preview.tab)) return restoreOrigin(withoutPreview(state), preview);
    // Hidden by the person: it stays hidden.
    if (!state.locations.rightPane.visible) {
        return withRightPane(restoreActive(removePreviewTab(state, preview), preview), { size: preview.previousSize });
    }
    // Another right-pane tab was chosen: that tab stays selected.
    if (pane.active !== preview.tab) return withRightPane(removePreviewTab(state, preview), { size: preview.previousSize });
    return state;
}
