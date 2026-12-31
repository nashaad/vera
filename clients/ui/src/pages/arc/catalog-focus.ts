import { useEffect, useRef, useState } from "react";
import { useOnShownAgain } from "./live-controls.tsx";
import type { VisibilitySource } from "./visibility-source.ts";

type CatalogForm = "new" | "edit" | "task";

// Closing a form gives focus back to the button that opened it, unless what it saved opens something else.
export function useCatalogForm() {
    const [form, setForm] = useState<CatalogForm | null>(null);
    const opener = useRef<HTMLElement | null>(null);
    useEffect(() => {
        if (form !== null) return;
        opener.current?.focus();
        opener.current = null;
    }, [form]);
    return {
        form,
        open: (next: CatalogForm) => {
            opener.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
            setForm(next);
        },
        cancel: () => setForm(null),
        finish: () => {
            opener.current = null;
            setForm(null);
        },
    };
}

// Coming back to a list from a record puts focus on the row or tile that opened it.
// Someone who came back through a tab keeps focus on the tab.
export function useOpenedRowFocus(visibility: VisibilitySource | null, attribute: "data-arc-project" | "data-arc-epic") {
    const page = useRef<HTMLDivElement>(null);
    const opened = useRef<number | null>(null);
    useOnShownAgain(visibility, () => {
        const key = opened.current;
        opened.current = null;
        if (key === null || document.activeElement?.closest(".arc-frame-tabs")) return;
        const row = page.current?.querySelector<HTMLElement>(`[${attribute}="${key}"]`);
        (row?.querySelector<HTMLElement>("button") ?? row)?.focus({ preventScroll: true });
    });
    return { page, remember: (key: number) => { opened.current = key; } };
}

export function focusSearch(from: Element) {
    from.closest("main")?.querySelector<HTMLInputElement>('input[type="search"], input.arc-search')?.focus();
}
