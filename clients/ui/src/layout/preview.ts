import { ROUTE_PANE_KIND } from "../pages/pane-route.ts";
import { kindIsShown } from "./content.ts";
import type { LayoutState, LocationState, PaneTab, PreviewState, RegistrySnapshot } from "./model.ts";
import { dropTabs, markActive, nextTabId } from "./tabs.ts";

// What the right pane was before the first preview. Previews replace each other, so this is copied
// from the first one and never re-read while a preview is open.
interface PreviewOrigin {
    readonly previousActive?: string;
    readonly previousVisible: boolean;
    readonly previousSize: number;
}

export function isPreviewTab(state: LayoutState, tabId: string): boolean {
    return state.preview?.tab === tabId;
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

function previewedTaskId(state: LayoutState): string | undefined {
    const preview = state.preview;
    if (preview === undefined) return undefined;
    const tab = state.panes.rightPane.tabs.find((candidate) => candidate.id === preview.tab);
    return tab?.route?.kind === "arcTask" ? tab.route.taskId : undefined;
}

function withoutPreview(state: LayoutState): LayoutState {
    const { preview: _preview, ...rest } = state;
    return rest;
}

// Drops the preview tab and its record. The other tabs keep their order and selection.
function removePreviewTab(state: LayoutState, preview: PreviewState): LayoutState {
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

// Shows a task in a new right-pane tab. The first preview records the pane; later ones replace the tab but keep that record.
export function previewTask(state: LayoutState, registry: RegistrySnapshot, taskId: string): LayoutState {
    if (previewedTaskId(state) === taskId) return state;
    if (!kindIsShown(state, registry, ROUTE_PANE_KIND)) return state;
    const previous = state.preview;
    const origin: PreviewOrigin = previous ?? originOf(state);
    const at = previous === undefined ? -1 : state.panes.rightPane.tabs.findIndex((tab) => tab.id === previous.tab);
    const cleared = previous === undefined ? state : removePreviewTab(state, previous);
    const fresh = nextTabId(cleared);
    const tab: PaneTab = { id: fresh.id, container: ROUTE_PANE_KIND, route: { kind: "arcTask", taskId } };
    const pane = cleared.panes.rightPane;
    const tabs = [...pane.tabs];
    tabs.splice(at === -1 ? tabs.length : at, 0, tab);
    const withTab: LayoutState = {
        ...cleared,
        panes: { ...cleared.panes, rightPane: { ...pane, tabs } },
        tabSeq: fresh.seq,
        preview: { ...origin, tab: tab.id },
    };
    return markActive(withTab, "rightPane", tab.id);
}

// Puts the right pane back as it was and removes the preview tab.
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
