import { useEffect, useLayoutEffect, useState, type RefObject } from "react";

const FOCUSABLE = 'button:not(:disabled), [href], input:not(:disabled), select, textarea, [tabindex]:not([tabindex="-1"])';

export function useHeldFocus(sheet: RefObject<HTMLElement | null>, active: boolean): void {
    const [held] = useState<{ opener?: Element | null }>(() => ({}));
    // Read after a closing menu has handed focus back to the button that opened it.
    useLayoutEffect(() => {
        held.opener ??= document.activeElement;
    }, [held]);

    useEffect(() => {
        const root = sheet.current;
        if (!active || root === null) return undefined;
        const items = (): HTMLElement[] => [...root.querySelectorAll<HTMLElement>(FOCUSABLE)];
        if (!root.contains(document.activeElement)) items()[0]?.focus();
        const onKey = (event: KeyboardEvent): void => {
            if (event.key !== "Tab") return;
            // A question stacked over this sheet keeps Tab to itself.
            const dialog = document.activeElement?.closest('[role="dialog"]');
            if (dialog && !dialog.contains(root)) return;
            const all = items();
            const edge = event.shiftKey ? all[0] : all.at(-1);
            if (root.contains(document.activeElement) && document.activeElement !== edge) return;
            event.preventDefault();
            (event.shiftKey ? all.at(-1) : all[0])?.focus();
        };
        window.addEventListener("keydown", onKey);
        return () => {
            window.removeEventListener("keydown", onKey);
            const moved = document.activeElement !== document.body && !root.contains(document.activeElement);
            if (!moved && held.opener instanceof HTMLElement && held.opener.isConnected) held.opener.focus();
        };
    }, [sheet, active, held]);
}
