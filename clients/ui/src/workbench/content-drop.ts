import type { DragPayload } from "./drag.tsx";
import { isMovableContent, type MoveToCenter, type MoveToSide } from "./state.ts";

export type ContentDropDestination = "center" | "rightBody" | "rightHeader";
export type ContentMove = MoveToCenter | MoveToSide;

export interface ContentDropContext {
    readonly destination: ContentDropDestination;
    readonly visible: boolean;
    readonly browserShown: boolean;
    readonly candidate: ContentMove | undefined;
    readonly accepted: boolean;
}

export function contentDropIntent(payload: DragPayload, context: ContentDropContext): ContentMove | undefined {
    const { destination, visible, browserShown, candidate, accepted } = context;
    if (!visible || !accepted || candidate === undefined || candidate.tab !== payload.id) return undefined;
    if (payload.kind === "center") {
        if (destination === "center" || candidate.from !== "center") return undefined;
        if (destination === "rightBody" && browserShown) return undefined;
        return candidate;
    }
    if (payload.kind === "tab" && destination === "center" && candidate.from === "rightPane"
        && isMovableContent(payload.container)) return candidate;
    return undefined;
}
