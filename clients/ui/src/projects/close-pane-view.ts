import type { LayoutAction } from "../layout/reducer.ts";
import { clearProjectThread, projectViewState, selectProjectPanel } from "./selection.ts";

function rightPane(): Element | null {
    return globalThis.document?.querySelector('[data-location="rightPane"]') ?? null;
}

export function projectViewCoversTabs(): boolean {
    return projectViewState() !== undefined
        && rightPane()?.querySelector('[data-project-tab][aria-selected="true"]') != null;
}

// The tab of the thread opened in the right pane. Only an opened thread has the breadcrumb back to the list.
function openedThreadTab(): string | undefined {
    const pane = rightPane();
    if (projectViewState() === undefined || pane?.querySelector(".project-breadcrumb") == null) return undefined;
    return pane.querySelector<HTMLElement>('[data-tab][aria-selected="true"]')?.dataset.tab;
}

// True when a change that leaves these tabs in the right pane would have closed the opened thread.
export function closesProjectThread(remaining: readonly { readonly id: string }[]): boolean {
    const thread = openedThreadTab();
    return thread !== undefined && !remaining.some((tab) => tab.id === thread);
}

// Close Tab on a project's right pane: Threads and Context stay as they are, and an opened thread goes back
// to the list. False when the pane shows an ordinary tab. `activeAfter` names the tab a change would leave active.
export function closeProjectPaneView(
    dispatch: (action: LayoutAction) => void,
    activeAfter: (action: LayoutAction) => string | undefined,
): boolean {
    const view = projectViewState();
    if (view === undefined) return false;
    if (projectViewCoversTabs()) return true;
    const tab = openedThreadTab();
    if (tab === undefined) return false;
    const close: LayoutAction = { type: "closeTab", tab };
    // The list stays in front only over the tab that was active when it opened.
    const behind = activeAfter(close) ?? "";
    dispatch(close);
    clearProjectThread();
    selectProjectPanel(view.coordinatorId, "threads", behind);
    return true;
}
