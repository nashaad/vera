import type { ContentAreaId } from "../layout/model.ts";
import type { DragPayload } from "./drag.tsx";
import type { OpenItem } from "./state.ts";

export type ContentDropDestination = "center" | "rightBody" | "rightHeader";
export type ContentMove = OpenItem;

export interface ContentDropContext {
    readonly destination: ContentDropDestination;
    readonly visible: boolean;
    readonly accepted: boolean;
}

export function contentDropIntent(payload: DragPayload, context: ContentDropContext): OpenItem | undefined {
    if (!context.visible || !context.accepted || payload.kind !== "item") return undefined;
    const area: ContentAreaId = context.destination === "center" ? "center" : "rightPane";
    return { type: "openItem", itemType: payload.type, id: payload.id, area };
}
