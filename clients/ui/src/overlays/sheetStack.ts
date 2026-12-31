import { useLayoutEffect, useRef } from "react";

import { useTabShown } from "../workbench/tab-context.tsx";

// One sheet shows at a time, a prompt stacks on top of it, and Escape reaches only the top one.
// A sheet in a hidden tab is out of the stack until the tab is shown again.

export interface SheetLayer {
    // Called when another sheet replaces this one.
    readonly close: () => void;
    // What Escape does, where that differs from closing.
    readonly escape?: (() => void) | undefined;
    // A prompt keeps the sheets under it open and keeps new ones from opening.
    readonly prompt?: boolean;
    // Runs before another sheet is opened. Returning true keeps that sheet from opening.
    readonly beforeReplaced?: (() => boolean) | undefined;
}

interface Entry {
    readonly current: SheetLayer;
}

const stack: Entry[] = [];

export function escapeTopSheet(): void {
    const top = stack.at(-1)?.current;
    if (top !== undefined) (top.escape ?? top.close)();
}

export function replacementStopped(): boolean {
    return stack.some((entry) => entry.current.beforeReplaced?.() === true);
}

function onKey(event: KeyboardEvent): void {
    if (event.key !== "Escape" || event.defaultPrevented || stack.length === 0) return;
    event.preventDefault();
    escapeTopSheet();
}

export function useSheetLayer(layer: SheetLayer): void {
    const latest = useRef(layer);
    latest.current = layer;
    const shown = useTabShown();
    // Not keyed on the callbacks: registering again on a new one would move the sheet to the top.
    useLayoutEffect(() => {
        if (!shown) return undefined;
        if (latest.current.prompt !== true) {
            for (const entry of [...stack]) {
                if (entry.current.prompt !== true) entry.current.close();
            }
        }
        // A shown tab brings its sheet and confirmation back together, in either order.
        const firstPrompt = stack.findIndex((entry) => entry.current.prompt === true);
        const belowPrompts = latest.current.prompt !== true && firstPrompt >= 0;
        stack.splice(belowPrompts ? firstPrompt : stack.length, 0, latest);
        // Adding the same listener twice does nothing.
        window.addEventListener("keydown", onKey);
        return () => {
            stack.splice(stack.indexOf(latest), 1);
            if (stack.length === 0) window.removeEventListener("keydown", onKey);
        };
    }, [shown]);
}

// A hidden pane keeps its prompt mounted, so that one does not count.
export function promptShown(): boolean {
    if (!stack.some((entry) => entry.current.prompt === true)) return false;
    return Array.from(document.querySelectorAll("[data-prompt]"))
        .some((prompt) => prompt.closest("[hidden]") === null);
}
