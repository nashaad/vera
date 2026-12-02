import { useEffect, useRef } from "react";

import { MOVE_TAB_TO_CENTER } from "../commands/menus.ts";
import { currentRoute, routeTitle } from "../pages/routes.ts";
import { useRouter } from "../pages/router.tsx";
import { useWorkbench } from "./context.tsx";
import { moveToCenter, moveToSide } from "./content-moves.ts";
import { isMovableContent } from "./state.ts";
import { useTabTitle } from "./tab-context.tsx";

export function ContentMoveCommands() {
    const router = useRouter();
    const { layout } = useWorkbench();
    const latest = useRef({ router, layout });
    latest.current = { router, layout };
    useEffect(() => router.commands.register({
        id: MOVE_TAB_TO_CENTER,
        title: "Move to center",
        needsArgs: true,
        run: (args) => {
            if (args === null || typeof args !== "object" || !("tab" in args) || typeof args.tab !== "string") return;
            const { router: current, layout: resolved } = latest.current;
            const action = moveToCenter(current.workbench, resolved, args.tab);
            if (action !== undefined && current.canMoveContent(action)) current.moveContent(action);
        },
    }), [router.commands]);
    return null;
}

export function CenterContentStrip() {
    const router = useRouter();
    const { layout } = useWorkbench();
    const center = router.workbench.layout.center;
    const title = useTabTitle(center?.id ?? "");
    if (center === undefined || !isMovableContent(center.container)) return null;
    const action = moveToSide(router.workbench, layout);
    const enabled = action !== undefined && router.canMoveContent(action);
    const name = title ?? routeTitle(currentRoute(router.workbench.router)) ?? "Content";
    return (
        <div className="content-strip" data-content-strip="center">
            <span className="content-strip-title">{name}</span>
            <button type="button" className="content-move" disabled={!enabled}
                onClick={() => { if (action !== undefined) router.moveContent(action); }}>
                Move to side pane
            </button>
        </div>
    );
}

export function SideContentMove() {
    const router = useRouter();
    const { layout } = useWorkbench();
    const tab = layout.locations.rightPane.activeTab;
    if (tab === undefined || !isMovableContent(tab.container.id)) return null;
    const action = moveToCenter(router.workbench, layout, tab.id);
    const enabled = action !== undefined && router.canMoveContent(action);
    return (
        <button type="button" className="content-move" disabled={!enabled}
            onClick={() => { if (action !== undefined) router.moveContent(action); }}>
            Move to center
        </button>
    );
}
