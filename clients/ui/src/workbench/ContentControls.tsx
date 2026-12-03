import { useEffect, useRef, type DragEvent, type MouseEvent } from "react";

import { MOVE_TAB_TO_CENTER, MOVE_TAB_TO_SIDE } from "../commands/menus.ts";
import { useRouter } from "../pages/router.tsx";
import { useWorkbench } from "./context.tsx";
import { moveToCenter, moveToSide } from "./content-moves.ts";
import { useDrag } from "./drag.tsx";
import { isMovableContent } from "./state.ts";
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
                const { router: current, layout: resolved } = latest.current;
                const action = moveToCenter(current.getWorkbench(), resolved, args.tab);
                if (action !== undefined && current.canMoveContent(action)) current.moveContent(action);
            },
        });
        const disposeSide = router.commands.register({
            id: MOVE_TAB_TO_SIDE,
            title: "Move to side pane",
            needsArgs: true,
            run: (args) => {
                if (args === null || typeof args !== "object" || !("tab" in args) || typeof args.tab !== "string") return;
                const { router: current, layout: resolved } = latest.current;
                const state = current.getWorkbench();
                if (state.layout.center?.id !== args.tab) return;
                const action = moveToSide(state, resolved);
                if (action !== undefined && current.canMoveContent(action)) current.moveContent(action);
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
    const center = workbench.layout.center;
    const published = useTabTitle(center?.id ?? "");
    const movable = center !== undefined && isMovableContent(center.container);
    return (
        <span className="titlebar-title"
            {...(movable && center !== undefined ? {
                draggable: true,
                "data-content-drag": "center",
                onDragStart: (event: DragEvent) => start({ kind: "center", id: center.id }, event),
                onContextMenu: (event: MouseEvent) => {
                    event.preventDefault();
                    event.stopPropagation();
                    const action = moveToSide(workbench, layout);
                    openMenu([{
                        kind: "item",
                        label: "Move to side pane",
                        command: MOVE_TAB_TO_SIDE,
                        args: { tab: center.id },
                        disabled: action === undefined || !router.canMoveContent(action),
                    }], { x: event.clientX, y: event.clientY });
                },
            } : {})}>
            {movable ? published ?? title : title}
        </span>
    );
}
