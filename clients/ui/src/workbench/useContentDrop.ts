import { useCallback } from "react";

import { useRouter } from "../pages/router.tsx";
import { contentDropIntent, type ContentDropDestination, type ContentMove } from "./content-drop.ts";
import { useDropTarget, type DragPayload, type DropTarget } from "./drag.tsx";

interface ContentDropActions {
    readonly decide: (payload: DragPayload) => ContentMove | undefined;
    readonly move: (payload: DragPayload) => void;
}

export function useContentDropActions(destination: ContentDropDestination, visible: boolean): ContentDropActions {
    const router = useRouter();
    const decide = useCallback((payload: DragPayload): ContentMove | undefined => {
        if (payload.kind !== "item") return undefined;
        const area = destination === "center" ? "center" : "rightPane";
        return contentDropIntent(payload, { destination, visible, accepted: router.canDropItem(payload, area) });
    }, [destination, visible, router]);
    const move = useCallback((payload: DragPayload): void => {
        const action = decide(payload);
        if (action !== undefined) router.dropItem({ type: action.itemType, id: action.id }, action.area);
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
