import type { LayoutAction } from "../layout/reducer.ts";
import type { ResolvedLayout } from "../layout/resolve.ts";
import { CORE_VIEWS } from "../registry/core.ts";

export interface WindowFillTarget {
    readonly tab: string;
    readonly view: string;
}

let target: WindowFillTarget | undefined;
const listeners = new Set<() => void>();

export function subscribeWindowFill(listener: () => void): () => void {
    listeners.add(listener);
    return () => listeners.delete(listener);
}

export function windowFillSnapshot(): boolean {
    return target !== undefined;
}

function setWindowFill(nextTarget: WindowFillTarget | undefined): void {
    const value = nextTarget !== undefined;
    if ((target !== undefined) === value) return;
    target = nextTarget;
    if (typeof document !== "undefined") {
        document.documentElement.toggleAttribute("data-window-fill", value);
    }
    for (const listener of listeners) listener();
}

export function fillWindow(nextTarget: WindowFillTarget): void {
    setWindowFill(nextTarget);
}

export function restoreWindowFill(): void {
    setWindowFill(undefined);
}

export function canFillWindow(layout: ResolvedLayout, candidate: WindowFillTarget): boolean {
    if (candidate.view !== CORE_VIEWS.files && candidate.view !== CORE_VIEWS.changes) return false;
    const pane = layout.locations.rightPane;
    const tab = pane.activeTab;
    if (!pane.visible || tab?.id !== candidate.tab || tab.container.id !== candidate.view || tab.container.hidden) return false;
    const shown = tab.container.views.filter((view) => !view.hidden);
    const view = shown.find((entry) => entry.id === candidate.view);
    return view !== undefined && (!view.collapsed || shown.length === 1);
}

export function windowFillTarget(): WindowFillTarget | undefined {
    return target;
}

export function reconcileWindowFill(layout: ResolvedLayout, action?: LayoutAction): void {
    if (target === undefined) return;
    const reset = action?.type === "resetLayout"
        || (action?.type === "resetView" && action.view === target.view)
        || (action?.type === "resetContainer" && action.container === target.view);
    if (reset || !canFillWindow(layout, target)) restoreWindowFill();
}
