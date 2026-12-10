// What counts as something drawn over a native surface. The browser placeholder and the project
// panel share the list so one overlay rule covers both.
export const SURFACE_OVERLAYS = '[role="dialog"], [role="menu"], [role="listbox"], .sheet-scrim, .wizard-scrim, [data-popover]';

// Toasts are drawn over the panel as well, and the browser placeholder's list leaves them out.
export const PROJECT_PANEL_OVERLAYS = `${SURFACE_OVERLAYS}, .toast`;

export interface SurfaceRect {
    readonly left: number;
    readonly right: number;
    readonly top: number;
    readonly bottom: number;
}

// True when a visible overlay covers any part of the rect. A hidden or zero-size node never counts.
export function overlayCovers(rect: SurfaceRect, selectors: string = SURFACE_OVERLAYS): boolean {
    return [...document.querySelectorAll<HTMLElement>(selectors)].some((node) => {
        if (node.getClientRects().length === 0 || getComputedStyle(node).visibility === "hidden") return false;
        const box = node.getBoundingClientRect();
        return box.left < rect.right && box.right > rect.left && box.top < rect.bottom && box.bottom > rect.top;
    });
}
