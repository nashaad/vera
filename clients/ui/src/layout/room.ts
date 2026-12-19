import { withoutProjectCenter } from "./center-tabs.ts";
import { moveContentTab } from "./content.ts";
import { endPreview } from "./preview.ts";
import type { LayoutState, RegistrySnapshot, RoomState } from "./model.ts";
import type { LayoutAction } from "./reducer.ts";

export interface RoomOpen {
    readonly container: string;
    readonly tab: string;
    readonly hideSidebar: boolean;
    readonly pagePath?: string;
}

export type Reduce = (state: LayoutState, action: LayoutAction, registry: RegistrySnapshot) => LayoutState;

function setRoom(state: LayoutState, room: RoomState | undefined): LayoutState {
    const { room: _previous, ...rest } = state;
    return room === undefined ? rest : { ...rest, room };
}

// Shows every pane the room still holds and removes the room.
export function withoutRoom(state: LayoutState): LayoutState {
    const room = state.room;
    if (room === undefined) return state;
    const locations = {
        ...state.locations,
        sidebar: room.sidebar ? { ...state.locations.sidebar, visible: true } : state.locations.sidebar,
        rightPane: room.rightPane ? { ...state.locations.rightPane, visible: true } : state.locations.rightPane,
    };
    return setRoom({ ...state, locations }, undefined);
}

function shownCenterTab(state: LayoutState): string | undefined {
    const { tabs, active } = state.panes.center;
    return (tabs.find((tab) => tab.id === active) ?? tabs[0])?.id;
}

// Keeps the room while its center tab is shown. A pane that is visible again belongs to the person now.
export function settleRoom(state: LayoutState): LayoutState {
    const room = state.room;
    if (room === undefined) return state;
    if (shownCenterTab(state) !== room.tab) return withoutRoom(state);
    const sidebar = room.sidebar && !state.locations.sidebar.visible;
    const rightPane = room.rightPane && !state.locations.rightPane.visible;
    if (sidebar === room.sidebar && rightPane === room.rightPane) return state;
    return setRoom(state, sidebar || rightPane ? { tab: room.tab, sidebar, rightPane } : undefined);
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

// Shows a tab in the center with the right pane closed. The sidebar closes too when `hideSidebar` is set
// and it was open. It starts from what the panes were before any hiding, so a second open hides them again.
export function openWithRoom(state: LayoutState, registry: RegistrySnapshot, open: RoomOpen, reduce: Reduce): LayoutState {
    // A preview ends first, so a pane that only the preview opened is not recorded as visible.
    const base = withoutRoom(endPreview(state));
    const before = { sidebar: base.locations.sidebar.visible, rightPane: base.locations.rightPane.visible };
    const placed = showInCenter(base, registry, open, reduce);
    if (placed === undefined) return state;
    const room: RoomState = {
        tab: open.tab,
        sidebar: open.hideSidebar && before.sidebar,
        rightPane: before.rightPane,
    };
    const hidden: LayoutState = {
        ...placed,
        locations: {
            ...placed.locations,
            sidebar: { ...placed.locations.sidebar, visible: before.sidebar && !room.sidebar },
            rightPane: { ...placed.locations.rightPane, visible: false },
        },
    };
    return setRoom(hidden, room.sidebar || room.rightPane ? room : undefined);
}
