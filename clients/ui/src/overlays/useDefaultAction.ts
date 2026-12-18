import { useEffect, type RefObject } from "react";

// A confirmation's main button: marked, or the primary button in a sheet foot.
const DEFAULT_ACTION = "[data-default-action]:not(:disabled), .session-sheet-foot .button-primary:not(:disabled)";

// Focuses a confirmation's main button when it opens, so Enter confirms it. A sheet that
// already placed focus inside itself, such as on a text field or Cancel, keeps it.
// `ready` is false while the button is disabled; focus moves once it turns true.
export function useDefaultAction(sheet: RefObject<HTMLElement | null>, ready = true): void {
    useEffect(() => {
        const root = sheet.current;
        if (!ready || root === null || root.contains(document.activeElement)) return;
        root.querySelector<HTMLElement>(DEFAULT_ACTION)?.focus();
    }, [sheet, ready]);
}
