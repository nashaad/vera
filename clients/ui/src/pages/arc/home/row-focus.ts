import { useLayoutEffect, useRef, type RefObject } from "react";

interface Departure {
    readonly index: number;
    readonly count: number;
}

// Call the returned function with a row's key and the write that removes it.
// When the write fails, the departure is forgotten, so a later refresh never moves focus.
// Focus moves only when nothing holds it: after a removal it is on the body, or on nothing at all.
// Focus goes to the same button in the next row, else the previous row, else the section heading.
export function useRowFocus(scope: RefObject<HTMLElement | null>, list: string, keys: readonly string[]): (key: string, write: Promise<boolean>) => void {
    const departure = useRef<Departure | null>(null);
    const signature = keys.join("\n");
    useLayoutEffect(() => {
        const pending = departure.current;
        departure.current = null;
        if (pending === null || keys.length >= pending.count) return;
        focusAfterDeparture(scope.current, list, pending.index);
    }, [signature]);
    return (key, write) => {
        const mark: Departure = { index: keys.indexOf(key), count: keys.length };
        departure.current = mark;
        void write.then((succeeded) => {
            if (!succeeded && departure.current === mark) departure.current = null;
        });
    };
}

function focusAfterDeparture(scope: HTMLElement | null, list: string, index: number): void {
    if (!scope) return;
    const active = document.activeElement;
    if (active !== null && active !== document.body) return;
    const rows = scope.querySelectorAll<HTMLElement>(`[data-row-list="${list}"] [data-row-action]`);
    const heading = scope.closest(".arc-home-section")?.querySelector<HTMLElement>(".arc-home-toggle");
    const next = rows[Math.min(Math.max(index, 0), rows.length - 1)] ?? heading;
    next?.focus();
}
