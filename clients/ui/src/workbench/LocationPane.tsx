import type { Ref } from "react";

import { LOCATION_SIZES, LOCATION_TITLES, type LocationId } from "../layout/model.ts";
import { GENERIC_PAGE_KIND } from "../pagepane/kinds.ts";
import { useWorkbench } from "./context.tsx";
import { canDropInLocation, draggedContainer, useDrag, useDropTarget } from "./drag.tsx";
import { SidebarFoot } from "./SidebarFoot.tsx";
import { SidebarNav } from "./SidebarNav.tsx";
import { SidebarTop } from "./SidebarTop.tsx";
import { Switcher } from "./Switcher.tsx";
import { ViewStack } from "./ViewStack.tsx";

export interface LocationPaneProps {
    readonly location: Exclude<LocationId, "rightPane">;
    readonly bodyRef?: Ref<HTMLDivElement>;
    readonly paneRef?: Ref<HTMLElement>;
}

export function LocationPane({ location, bodyRef, paneRef }: LocationPaneProps) {
    const { layout, dispatch } = useWorkbench();
    const resolved = layout.locations[location];
    const active = resolved.active;
    const { payload } = useDrag();
    // One container needs no switcher: its view draws its own headings. The rows come back
    // with a second container, and during a drag so a container can still be dropped there.
    const sidebarSwitcher = resolved.containers.length !== 1 || payload !== undefined;
    const drop = useDropTarget({
        id: `body.${location}`,
        accepts: (dragged) => canDropInLocation(dragged, location)
            && (dragged.kind !== "view" || (active !== undefined && active.id !== GENERIC_PAGE_KIND)),
        onDrop: (dragged) => {
            if (dragged.kind === "view" && active !== undefined) {
                dispatch({ type: "moveView", view: dragged.id, to: { container: active.id } });
            } else if (dragged.kind === "view") {
                dispatch({ type: "moveView", view: dragged.id, to: { location } });
            } else {
                const container = draggedContainer(dragged);
                if (container !== undefined) dispatch({ type: "moveContainer", container, location });
            }
        },
    });

    const body = (
        <div
            ref={bodyRef}
            className="location-body"
            data-drop={drop.over ? "over" : drop.active ? "available" : undefined}
            {...drop.props}
        >
            {resolved.containers.map((container) => (
                <ViewStack key={container.id} container={container} active={container.id === active?.id} />
            ))}
        </div>
    );

    // The size is the height of the panel. A side pane's width is its basis and gives way, down
    // to its minimum, when the window is too narrow for the main area's minimum.
    const size = location === "panel"
        ? { height: resolved.size }
        : { flex: `0 1 ${resolved.size}px`, minWidth: LOCATION_SIZES[location].min };
    return (
        <section
            ref={paneRef}
            className="location"
            data-location={location}
            aria-label={LOCATION_TITLES[location]}
            style={size}
        >
            {location === "sidebar" ? (
                <>
                    <SidebarTop />
                    <SidebarNav />
                    {sidebarSwitcher ? <Switcher location="sidebar" variant="nav" /> : null}
                </>
            ) : null}
            {location === "panel" ? <Switcher location="panel" variant="tabs" /> : null}
            {body}
            {location === "sidebar" ? <SidebarFoot /> : null}
        </section>
    );
}
