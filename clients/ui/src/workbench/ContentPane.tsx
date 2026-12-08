import type { Ref } from "react";

import { HeaderToggle } from "../components/HeaderToggle.tsx";
import { LOCATION_SIZES, type ContentAreaId } from "../layout/model.ts";
import { GENERIC_PAGE_KIND } from "../pagepane/kinds.ts";
import { contentElementId } from "./content-id.ts";
import { ContentTabs } from "./ContentTabs.tsx";
import { useWorkbench } from "./context.tsx";
import { canDropInLocation, draggedContainer, useDropTarget, type DropTarget } from "./drag.tsx";
import { PaneContextAction } from "./PaneContextAction.tsx";
import { PaneLauncher } from "./PaneLauncher.tsx";
import { PaneTiles } from "./PaneTiles.tsx";
import { useWindowFill } from "./WindowFillButton.tsx";

export interface ContentPaneProps {
    readonly area: ContentAreaId;
    readonly bodyRef?: Ref<HTMLDivElement>;
    readonly paneRef?: Ref<HTMLElement>;
    readonly contentDrop?: DropTarget;
    readonly platform?: string;
}

export function ContentPane({ area, bodyRef, paneRef, contentDrop, platform }: ContentPaneProps) {
    const { layout, dispatch } = useWorkbench();
    const filled = useWindowFill();
    const pane = layout.panes[area];
    const active = pane.activeTab?.container;
    const drop = useDropTarget({
        id: `body.${area}`,
        accepts: (dragged) => area === "rightPane" && canDropInLocation(dragged, "rightPane")
            && (dragged.kind !== "view" || ((active !== undefined && active.id !== GENERIC_PAGE_KIND) || pane.tabs.length === 0)),
        onDrop: (dragged) => {
            if (dragged.kind === "view") {
                dispatch({ type: "moveView", view: dragged.id, to: active === undefined ? { location: "rightPane" } : { container: active.id } });
            } else {
                const container = draggedContainer(dragged);
                if (container !== undefined) dispatch({ type: "moveContainer", container, location: "rightPane" });
            }
        },
    });
    const bodyDrop = contentDrop?.active ? contentDrop : drop;
    // A center that holds one tab has nothing to switch between or add to.
    const single = area === "center" && layout.centerLimit === 1 && pane.tabs.length <= 1;
    const size = area === "center"
        ? { flex: "1 1 0" }
        : { flex: `0 1 ${layout.locations.rightPane.size}px`, minWidth: LOCATION_SIZES.rightPane.min };
    return <section ref={paneRef} className="location" data-location={area} data-content-area={area}
        aria-label={area === "center" ? "Main area" : "Right Pane"} style={size}>
        <div className="pane-top" data-content-drop-region={area}
            data-content-drop-active={contentDrop?.active ? "true" : undefined} {...contentDrop?.props}>
            {single ? null : <ContentTabs area={area} />}
            {single ? null : <PaneLauncher area={area} platform={platform} />}
            <span className="spacer" />
            <PaneContextAction area={area} />
            {area === "rightPane" && !filled ? <HeaderToggle location="rightPane" /> : null}
        </div>
        <div ref={bodyRef} className="location-body" aria-owns={pane.tabs.map((tab) => contentElementId(tab.id)).join(" ") || undefined}
            data-drop={bodyDrop?.over ? "over" : bodyDrop?.active ? "available" : undefined}
            data-content-drop-region={area} {...bodyDrop?.props}>
            {pane.tabs.length === 0 ? <PaneTiles area={area} platform={platform} /> : null}
        </div>
    </section>;
}
