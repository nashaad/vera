import { withoutProjectCenter } from "./center-tabs.ts";
import { moveContentTab } from "./content.ts";
import { endPreview } from "./preview.ts";
import type { LayoutState, RegistrySnapshot, RoomState } from "./model.ts";
import type { LayoutAction } from "./reducer.ts";

export interface RoomOpen {
    readonly container: string;
    readonly tab: string;
    readonly pagePath?: string;
}

export type Reduce = (state: LayoutState, action: LayoutAction, registry: RegistrySnapshot) => LayoutState;

function setRoom(state: LayoutState, room: RoomState | undefined): LayoutState {
    const { room: _previous, ...rest } = state;
    return room === undefined ? rest : { ...rest, room };
}

// Shows the right pane again and removes the room.
export function withoutRoom(state: LayoutState): LayoutState {
    if (state.room === undefined) return state;
    return setRoom(withRightPane(state, true), undefined);
}

function withRightPane(state: LayoutState, visible: boolean): LayoutState {
    return { ...state, locations: { ...state.locations, rightPane: { ...state.locations.rightPane, visible } } };
}

function shownCenterTab(state: LayoutState): string | undefined {
    const { tabs, active } = state.panes.center;
    return (tabs.find((tab) => tab.id === active) ?? tabs[0])?.id;
}

// Keeps the room while its center tab is shown. A right pane that is visible again belongs to the person now.
export function settleRoom(state: LayoutState): LayoutState {
    const room = state.room;
    if (room === undefined) return state;
    if (shownCenterTab(state) !== room.tab) return withoutRoom(state);
    return state.locations.rightPane.visible ? setRoom(state, undefined) : state;
}

// Makes the tab the center's shown tab. Returns undefined when it cannot be shown there.
function showInCenter(state: LayoutState, registry: RegistrySnapshot, open: RoomOpen, reduce: Reduce): LayoutState | undefined {
    const center = withoutProjectCenter(registry);
    const inRight = state.panes.rightPane.tabs.some((tab) => tab.id === open.tab);
    const inCenter = state.panes.center.tabs.some((tab) => tab.id === open.tab);
    let next: LayoutState;
    if (inRight) next = moveContentTab(state, center, "rightPane", "center", open.tab);
    else if (inCenter) next = reduce(state, { type: "activateTab", tab: open.tab }, center);
    else next = reduce(state, {
        type: "openTab",
        container: open.container,
        tab: open.tab,
        area: "center",
        ...(open.pagePath === undefined ? {} : { pagePath: open.pagePath }),
    }, center);
    return next.panes.center.active === open.tab ? next : undefined;
}

// Shows a tab in the center with the right pane closed. The sidebar is never changed.
// It starts from the pane as it was before any hiding, so a second open hides it again.
export function openWithRoom(state: LayoutState, registry: RegistrySnapshot, open: RoomOpen, reduce: Reduce): LayoutState {
    // A preview ends first, so a pane that only the preview opened is not recorded as visible.
    const base = withoutRoom(endPreview(state));
    const wasVisible = base.locations.rightPane.visible;
    const placed = showInCenter(base, registry, open, reduce);
    if (placed === undefined) return state;
    return setRoom(withRightPane(placed, false), wasVisible ? { tab: open.tab } : undefined);
}
