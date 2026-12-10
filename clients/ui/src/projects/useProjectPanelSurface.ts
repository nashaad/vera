import { useEffect, useRef, useState, type RefObject } from "react";

import { overlayCovers, PROJECT_PANEL_OVERLAYS } from "../browser/surface-overlay.ts";
import type { ProjectPanelBounds } from "./panel-protocol.ts";

const ZERO: ProjectPanelBounds = { x: 0, y: 0, width: 0, height: 0 };

export interface ProjectPanelSurface {
    readonly ref: RefObject<HTMLDivElement | null>;
    // The bounds last reported to main, which a menu anchor is offset by.
    readonly bounds: () => ProjectPanelBounds;
    // The panel view failed to load or crashed; the caller renders the in-window panel instead.
    readonly failed: boolean;
}

// Keeps the native panel view over the placeholder element: opens it on the first usable rect, moves
// it on resize, hides it while a main-renderer overlay covers it and destroys it on unmount. A new
// project destroys the view and opens a fresh one. Main scales the rect by the window zoom, so these
// coordinates stay in the page's own CSS pixels.
export function useProjectPanelSurface(projectId: string): ProjectPanelSurface {
    const element = useRef<HTMLDivElement>(null);
    const lastBounds = useRef<ProjectPanelBounds>(ZERO);
    const [failed, setFailed] = useState(false);
    // A preload from before the native panel exists has no such channel; the in-window panel stays.
    const supported = typeof window.veraDesktop?.projectPanel === "function";

    useEffect(() => {
        const bridge = window.veraDesktop;
        if (bridge?.onProjectPanelFailure === undefined) return undefined;
        return bridge.onProjectPanelFailure(() => setFailed(true));
    }, []);

    useEffect(() => {
        const bridge = window.veraDesktop;
        if (failed || bridge?.projectPanel === undefined) return undefined;
        let frame = 0;
        let last = "";
        let lastPixelRatio = 0;
        let opened = false;
        let zoomQuery: MediaQueryList | undefined;
        const send = (bounds: ProjectPanelBounds | null): void => {
            if (bounds === null) {
                if (last === "null" || !opened) { last = "null"; return; }
                last = "null";
                void bridge.projectPanel("hide");
                return;
            }
            const key = JSON.stringify(bounds);
            if (key === last && window.devicePixelRatio === lastPixelRatio) return;
            last = key;
            lastPixelRatio = window.devicePixelRatio;
            lastBounds.current = bounds;
            if (!opened) {
                opened = true;
                void bridge.projectPanel("open", bounds);
            } else {
                void bridge.projectPanel("bounds", bounds);
            }
        };
        const update = (): void => {
            window.cancelAnimationFrame(frame);
            frame = window.requestAnimationFrame(() => {
                const node = element.current;
                if (node === null) {
                    send(null);
                    return;
                }
                const rect = node.getBoundingClientRect();
                if (rect.width <= 0 || rect.height <= 0 || overlayCovers(rect, PROJECT_PANEL_OVERLAYS)) {
                    send(null);
                    return;
                }
                send({ x: Math.max(0, rect.x), y: Math.max(0, rect.y), width: rect.width, height: rect.height });
            });
        };
        // A zoom change keeps the CSS layout unless the element is sized by the viewport, so the
        // pixel ratio is watched as well and the rect is re-reported when it changes.
        const watchZoom = (): void => {
            zoomQuery?.removeEventListener("change", onZoom);
            if (typeof window.matchMedia !== "function") return;
            zoomQuery = window.matchMedia(`(resolution: ${window.devicePixelRatio}dppx)`);
            zoomQuery.addEventListener("change", onZoom);
        };
        const onZoom = (): void => {
            update();
            watchZoom();
        };
        const observer = new MutationObserver(update);
        observer.observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ["class", "style", "hidden", "aria-hidden"] });
        const resize = new ResizeObserver(update);
        if (element.current !== null) resize.observe(element.current);
        window.addEventListener("resize", update);
        watchZoom();
        update();
        return () => {
            observer.disconnect();
            resize.disconnect();
            window.removeEventListener("resize", update);
            zoomQuery?.removeEventListener("change", onZoom);
            window.cancelAnimationFrame(frame);
            void bridge.projectPanel("destroy");
        };
    }, [failed, projectId]);

    return { ref: element, bounds: () => lastBounds.current, failed: failed || !supported };
}
