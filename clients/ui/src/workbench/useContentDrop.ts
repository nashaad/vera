import { useCallback } from "react";

import { useRouter } from "../pages/router.tsx";
import { CORE_CONTAINERS } from "../registry/core.ts";
import { contentDropIntent, type ContentDropDestination, type ContentMove } from "./content-drop.ts";
import { moveToCenter, moveToSide } from "./content-moves.ts";
import { useWorkbench } from "./context.tsx";
import { useDropTarget, type DragPayload, type DropTarget } from "./drag.tsx";
import { rightPaneAllowed } from "./state.ts";

interface ContentDropActions {
    readonly decide: (payload: DragPayload) => ContentMove | undefined;
    readonly move: (payload: DragPayload) => void;
}

export function useContentDropActions(destination: ContentDropDestination, visible: boolean): ContentDropActions {
    const router = useRouter();
    const { layout } = useWorkbench();
    const decide = useCallback((payload: DragPayload): ContentMove | undefined => {
        const current = router.getWorkbench();
        if (current.layout !== router.workbench.layout) return undefined;
        const source = payload.kind === "tab" ? current.layout.tabs.find((tab) => tab.id === payload.id) : undefined;
        if (payload.kind === "tab" && source?.container !== payload.container) return undefined;
        const candidate = payload.kind === "center" ? moveToSide(current, layout)
            : payload.kind === "tab" ? moveToCenter(current, layout, payload.id)
                : undefined;
        const right = layout.locations.rightPane;
        const browserShown = right.visible && rightPaneAllowed(current) && right.activeTab?.container.id === CORE_CONTAINERS.browser;
        return contentDropIntent(payload, {
            destination,
            visible,
            browserShown,
            candidate,
            accepted: candidate !== undefined && router.canMoveContent(candidate),
        });
    }, [destination, visible, router, layout]);
    const move = useCallback((payload: DragPayload): void => {
        const action = decide(payload);
        if (action !== undefined) router.moveContent(action);
    }, [decide, router]);
    return { decide, move };
}

export function useContentDropTarget(id: string, destination: ContentDropDestination, visible: boolean): DropTarget {
    const { decide, move } = useContentDropActions(destination, visible);
    const target = useDropTarget({ id, accepts: (payload) => decide(payload) !== undefined, onDrop: move });
    if (!target.active) return target;
    const region = destination === "center" ? "center" : "rightPane";
    return {
        ...target,
        props: {
            ...target.props,
            onDragLeave: (event) => {
                const next = event.relatedTarget;
                if (next instanceof Element && next.closest(`[data-content-drop-region="${region}"]`) !== null) return;
                target.props.onDragLeave?.(event);
            },
        },
    };
}
