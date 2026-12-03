import { useEffect, useSyncExternalStore } from "react";

import { RestoreIcon, WindowFillIcon } from "../components/Icons.tsx";
import { useWorkbench } from "./context.tsx";
import { usePaneTab } from "./tab-context.tsx";
import {
    canFillWindow,
    fillWindow,
    restoreWindowFill,
    subscribeWindowFill,
    windowFillSnapshot,
    type WindowFillTarget,
} from "./window-fill.ts";

export { restoreWindowFill } from "./window-fill.ts";

export function useWindowFillEscape(): void {
    useEffect(() => {
        const restoreOnEscape = (event: KeyboardEvent): void => {
            if (!windowFillSnapshot() || event.key !== "Escape") return;
            const pane = document.querySelector('[data-location="rightPane"]');
            const live = document.querySelector('[data-placement="rightPane"]:not([hidden])');
            if (pane?.contains(document.activeElement) || live?.contains(document.activeElement)) restoreWindowFill();
        };
        document.addEventListener("keydown", restoreOnEscape);
        return () => document.removeEventListener("keydown", restoreOnEscape);
    }, []);
}

export function useWindowFill(): boolean {
    return useSyncExternalStore(subscribeWindowFill, windowFillSnapshot, () => false);
}

export function ViewWindowFillButton({ view }: { readonly view: string }) {
    const { layout } = useWorkbench();
    const tab = usePaneTab();
    if (tab === undefined || !canFillWindow(layout, { tab, view })) return null;
    return <WindowFillButton target={{ tab, view }} />;
}

export function WindowFillButton({ target }: { readonly target: WindowFillTarget }) {
    const active = useWindowFill();

    return (
        <button
            type="button"
            className="icon-button"
            aria-label={active ? "Restore window" : "Fill window"}
            title={active ? "Restore window" : "Fill window"}
            aria-pressed={active}
            onClick={(event) => {
                if (active) restoreWindowFill();
                else {
                    fillWindow(target);
                    event.currentTarget.focus();
                }
            }}
        >{active ? <RestoreIcon /> : <WindowFillIcon />}</button>
    );
}
