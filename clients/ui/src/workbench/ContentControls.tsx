import { useEffect, useRef, type DragEvent, type MouseEvent } from "react";

import { MOVE_TAB_TO_CENTER, MOVE_TAB_TO_SIDE } from "../commands/menus.ts";
import { GENERIC_PAGE_KIND, pagePathOfKind } from "../pagepane/kinds.ts";
import { useRouter } from "../pages/router.tsx";
import { CORE_CONTAINERS } from "../registry/core.ts";
import { useWorkbench } from "./context.tsx";
import { moveToSide } from "./content-moves.ts";
import { useDrag } from "./drag.tsx";
import { isMovableContent, libraryShown } from "./state.ts";
import { useTabTitle } from "./tab-context.tsx";

export function ContentMoveCommands() {
    const router = useRouter();
    const { layout } = useWorkbench();
    const latest = useRef({ router, layout });
    latest.current = { router, layout };
    useEffect(() => {
        const disposeCenter = router.commands.register({
            id: MOVE_TAB_TO_CENTER,
            title: "Move to center",
            needsArgs: true,
            run: (args) => {
                if (args === null || typeof args !== "object" || !("tab" in args) || typeof args.tab !== "string") return;
                const { router: current } = latest.current;
                const item = { type: "pane.tab", id: args.tab };
                if (current.canDropItem(item, "center")) current.dropItem(item, "center");
            },
        });
        const disposeSide = router.commands.register({
            id: MOVE_TAB_TO_SIDE,
            title: "Move to side pane",
            needsArgs: true,
            run: (args) => {
                if (args === null || typeof args !== "object" || !("tab" in args) || typeof args.tab !== "string") return;
                const { router: current } = latest.current;
                if ("activeCenter" in args && args.activeCenter === true
                    && current.getWorkbench().layout.panes.center.active !== args.tab) return;
                const item = { type: "pane.tab", id: args.tab };
                if (current.canDropItem(item, "rightPane")) current.dropItem(item, "rightPane");
            },
        });
        return () => {
            disposeCenter();
            disposeSide();
        };
    }, [router.commands]);
    return null;
}

export function CenterContentTitle({ title }: { readonly title: string }) {
    const router = useRouter();
    const { workbench } = router;
    const { layout, openMenu } = useWorkbench();
    const { start } = useDrag();
    const center = workbench.layout.panes.center.tabs.find((tab) => tab.id === workbench.layout.panes.center.active);
    const published = useTabTitle(center?.id ?? "");
    const isPage = center?.container === GENERIC_PAGE_KIND
        || (center !== undefined && pagePathOfKind(center.container) !== undefined);
    const fallback = center?.route === undefined && center?.container !== CORE_CONTAINERS.chat && !isPage
        ? layout.panes.center.activeTab?.container.title ?? title : title;
    const movable = center !== undefined && isMovableContent(center.container);
    // The Library covers the center tab and shows its own heading, so the tab's title would name what is hidden.
    if (libraryShown(workbench)) return <span className="titlebar-title" />;
    return (
        <span className="titlebar-title"
            {...(movable && center !== undefined ? {
                draggable: true,
                "data-content-drag": "center",
                onDragStart: (event: DragEvent) => start({ kind: "item", type: "pane.tab", id: center.id }, event),
                onContextMenu: (event: MouseEvent) => {
                    event.preventDefault();
                    event.stopPropagation();
                    const action = moveToSide(workbench, layout);
                    openMenu([{
                        kind: "item",
                        label: "Move to side pane",
                        command: MOVE_TAB_TO_SIDE,
                        args: { tab: center.id, activeCenter: true },
                        disabled: action === undefined || !router.canMoveContent(action),
                    }], { x: event.clientX, y: event.clientY });
                },
            } : {})}>
            {movable ? published ?? fallback : title}
        </span>
    );
}
