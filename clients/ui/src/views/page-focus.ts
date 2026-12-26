import type { WorkbenchApi } from "../workbench/context.tsx";

interface Hidden {
    readonly sidebar: boolean;
    readonly rightPane: boolean;
}

let hidden: Hidden | undefined;

// Hides the sidebars around a page so it has the window to itself; off shows the ones this hid.
// A page in the right pane keeps that pane, since hiding it would hide the page.
export function setPageFocus(workbench: WorkbenchApi, tab: string | undefined, on: boolean): void {
    const { layout, dispatch } = workbench;
    if (on) {
        if (hidden !== undefined) return;
        const inRight = tab !== undefined && layout.panes.rightPane.tabs.some((candidate) => candidate.id === tab);
        const sidebar = layout.locations.sidebar.visible;
        const rightPane = !inRight && layout.locations.rightPane.visible;
        hidden = { sidebar, rightPane };
        if (sidebar) dispatch({ type: "setLocationVisible", location: "sidebar", visible: false });
        if (rightPane) dispatch({ type: "setLocationVisible", location: "rightPane", visible: false });
        return;
    }
    const restore = hidden;
    hidden = undefined;
    if (restore?.sidebar) dispatch({ type: "setLocationVisible", location: "sidebar", visible: true, automatic: true });
    if (restore?.rightPane) dispatch({ type: "setLocationVisible", location: "rightPane", visible: true, automatic: true });
}

// True once, when the user shows a sidebar this hid: the mode is over and the page should be told.
export function pageFocusEnded(workbench: WorkbenchApi): boolean {
    if (hidden === undefined) return false;
    const { locations } = workbench.layout;
    const shown = (hidden.sidebar && locations.sidebar.visible) || (hidden.rightPane && locations.rightPane.visible);
    if (!shown) return false;
    hidden = undefined;
    return true;
}
