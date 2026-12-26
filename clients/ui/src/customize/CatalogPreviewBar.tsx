import { useEffect } from "react";

import type { CatalogPreview } from "../protocol/extension-catalog.ts";
import type { DiscoverThemesState } from "./useDiscoverThemes.ts";

// Escape always stops at the preview, so an open Settings or sheet underneath stays open.
// It cancels the preview unless Install is already writing it.
export function endPreviewOnEscape(event: KeyboardEvent, { keeping, cancel }: Pick<DiscoverThemesState, "keeping" | "cancel">): void {
    if (event.key !== "Escape") return;
    event.preventDefault();
    if (!keeping) cancel();
}

export function CatalogPreviewBar({ preview, state }: { readonly preview: CatalogPreview; readonly state: DiscoverThemesState }) {
    const { keeping, cancel } = state;
    useEffect(() => {
        const onKey = (event: KeyboardEvent): void => endPreviewOnEscape(event, { keeping, cancel });
        document.addEventListener("keydown", onKey);
        return () => document.removeEventListener("keydown", onKey);
    }, [keeping, cancel]);
    return (
        <div className="catalog-bar" role="region" aria-label="Theme preview" data-catalog-bar={preview.id}>
            <span className="catalog-bar-text">
                Previewing {preview.name} {preview.version}.{preview.replaces === undefined ? "" : ` Replaces version ${preview.replaces}.`}
            </span>
            <span className="customize-card-actions">
                <button type="button" className="solid-btn" disabled={keeping} data-catalog-keep onClick={state.keep}>
                    Install
                </button>
                <button type="button" className="ghost-btn" disabled={keeping} data-catalog-cancel onClick={state.cancel}>
                    Cancel
                </button>
            </span>
        </div>
    );
}
