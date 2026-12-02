import { useLayoutEffect, useRef } from "react";

// One sheet shows at a time, a prompt stacks on top of it, and Escape reaches only the top one.

export interface SheetLayer {
    // Called when another sheet replaces this one.
    readonly close: () => void;
    // What Escape does, where that differs from closing.
    readonly escape?: (() => void) | undefined;
    // A prompt keeps the sheets under it open and keeps new ones from opening.
    readonly prompt?: boolean;
}

interface Entry {
    readonly current: SheetLayer;
}

const stack: Entry[] = [];

export function escapeTopSheet(): void {
    const top = stack.at(-1)?.current;
    if (top !== undefined) (top.escape ?? top.close)();
}

function onKey(event: KeyboardEvent): void {
    if (event.key !== "Escape" || event.defaultPrevented || stack.length === 0) return;
    event.preventDefault();
    escapeTopSheet();
}

export function useSheetLayer(layer: SheetLayer): void {
    const latest = useRef(layer);
    latest.current = layer;
    // Registered once per mount: registering again on a new callback would move the sheet to the top.
    useLayoutEffect(() => {
        if (latest.current.prompt !== true) {
            for (const entry of [...stack]) {
                if (entry.current.prompt !== true) entry.current.close();
            }
        }
        stack.push(latest);
        // Adding the same listener twice does nothing.
        window.addEventListener("keydown", onKey);
        return () => {
            stack.splice(stack.indexOf(latest), 1);
            if (stack.length === 0) window.removeEventListener("keydown", onKey);
        };
    }, []);
}

// A hidden pane keeps its prompt mounted, so that one does not count.
export function promptShown(): boolean {
    if (!stack.some((entry) => entry.current.prompt === true)) return false;
    return Array.from(document.querySelectorAll("[data-prompt]"))
        .some((prompt) => prompt.closest("[hidden]") === null);
}
