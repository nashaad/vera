import { useEffect, useRef, type DragEvent, type MouseEvent } from "react";

import { MOVE_TAB_TO_CENTER, MOVE_TAB_TO_SIDE } from "../commands/menus.ts";
import { GENERIC_PAGE_KIND, pagePathOfKind } from "../pagepane/kinds.ts";
import { useRouter } from "../pages/router.tsx";
import { useProjectView } from "../projects/selection.ts";
import { CORE_CONTAINERS } from "../registry/core.ts";
import { SessionIcon } from "../session/SessionIcon.tsx";
import { generatedSessionGlyph } from "../session/session-glyphs.ts";
import { useSessionTags } from "../state/useSessionTags.ts";
import { useWorkbench } from "./context.tsx";
import { moveToSide } from "./content-moves.ts";
import { useDrag } from "./drag.tsx";
import { fullPageShown, isMovableContent } from "./state.ts";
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

function ProjectTitleIcon({ projectId }: { readonly projectId: string }) {
    const tags = useSessionTags();
    const chosen = Object.hasOwn(tags.sessions, projectId) ? tags.sessions[projectId]?.icon : undefined;
    return (
        <span className="titlebar-project-tile" aria-hidden="true">
            <SessionIcon sessionId={projectId} subagent={false}
                icon={chosen ?? generatedSessionGlyph(projectId)} className="titlebar-project-glyph" />
        </span>
    );
}

export function CenterContentTitle({ title }: { readonly title: string }) {
    const router = useRouter();
    const { workbench } = router;
    const { layout, openMenu } = useWorkbench();
    const { start } = useDrag();
    const project = useProjectView();
    const center = workbench.layout.panes.center.tabs.find((tab) => tab.id === workbench.layout.panes.center.active);
    const published = useTabTitle(center?.id ?? "");
    const isPage = center?.container === GENERIC_PAGE_KIND
        || (center !== undefined && pagePathOfKind(center.container) !== undefined);
    const fallback = center?.route === undefined && center?.container !== CORE_CONTAINERS.chat && !isPage
        ? layout.panes.center.activeTab?.container.title ?? title : title;
    const movable = center !== undefined && isMovableContent(center.container);
    // A full page shows its own heading.
    if (fullPageShown(workbench)) return <span className="titlebar-title" />;
    const shown = project === undefined
        ? <>{movable ? published ?? fallback : title}</>
        : <>
            <ProjectTitleIcon projectId={project.project.id} />
            <span className="titlebar-project-name">{project.project.title}</span>
        </>;
    return (
        <span className={project === undefined ? "titlebar-title" : "titlebar-title titlebar-project-title"}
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
            {shown}
        </span>
    );
}
