import { useEffect, useRef, useState, useSyncExternalStore, type ReactNode } from "react";

import { visibleBrowserTab } from "../browser/visibility.ts";
import { MOVE_TAB_TO_CENTER, MOVE_TAB_TO_SIDE, tabMenu } from "../commands/menus.ts";
import { XIcon } from "../components/Icons.tsx";
import type { ContentAreaId } from "../layout/model.ts";
import type { ResolvedTab } from "../layout/resolve.ts";
import { CORE_CONTAINERS } from "../registry/core.ts";
import { chatTabs } from "../chat/store.ts";
import { useViewEnvironment } from "../views/env.tsx";
import { pageTabs } from "../pagepane/store.ts";
import { useRouter } from "../pages/router.tsx";
import { clearProjectPanel, clearProjectThread, useFollowedProjectThread } from "../projects/selection.ts";
import { ContainerIcon } from "./ContainerIcon.tsx";
import { contentElementId } from "./content-id.ts";
import { useIsShown, useWorkbench } from "./context.tsx";
import { canDropInLocation, draggedContainer, dropIndex, useDrag, useDropTarget } from "./drag.tsx";
import { isResolvedPageTab } from "../layout/full-page.ts";
import { fullPageShown, rightPaneAllowed } from "./state.ts";
import { useTabTitles } from "./tab-context.tsx";
import { baseTabLabel, distinctTabLabels } from "./tab-labels.ts";
import { useTabDot } from "./tabDots.ts";

interface Marker {
    readonly id: string;
    readonly side: "before" | "after";
}

export function ContentTabs({ area, suppressActive = false, leading }: {
    readonly area: ContentAreaId;
    // A project panel is in front of the pane; no layout tab is the active one.
    readonly suppressActive?: boolean;
    readonly leading?: ReactNode;
}) {
    const { layout, dispatch } = useWorkbench();
    const router = useRouter();
    const { connection } = useViewEnvironment();
    const chats = useSyncExternalStore(chatTabs.subscribe, chatTabs.snapshot);
    const followed = useFollowedProjectThread();
    useSyncExternalStore(pageTabs.subscribe, pageTabs.revision);
    const published = useTabTitles();
    const saved = new Map(router.workbench.layout.panes.center.tabs.concat(router.workbench.layout.panes.rightPane.tabs).map((tab) => [tab.id, tab.session] as const));
    const labels = distinctTabLabels(layout.panes[area].tabs.map((tab) => ({
        id: tab.id,
        label: baseTabLabel(tab, { published, place: pageTabs.place, chats, saved, rows: connection.sessionRows ?? [] }),
    })));
    const rightShown = useIsShown("rightPane") && rightPaneAllowed(router.workbench);
    const { payload } = useDrag();
    const ref = useRef<HTMLDivElement>(null);
    const [marker, setMarker] = useState<Marker>();
    const pane = layout.panes[area];
    // The center leaves its full pages off the strip. Beside a full page the pane shows the preview alone.
    const drawn = area === "center" ? pane.tabs.filter((tab) => !isResolvedPageTab(tab))
        : fullPageShown(router.workbench) ? pane.tabs.filter((tab) => tab.id === router.workbench.layout.preview?.tab)
        : pane.tabs;
    useEffect(() => { if (payload === undefined) setMarker(undefined); }, [payload]);
    const remaining = (): HTMLElement[] => [...(ref.current?.querySelectorAll<HTMLElement>("[data-tab]") ?? [])]
        .filter((element) => !(payload?.kind === "item" && payload.type === "pane.tab" && element.dataset.tab === payload.id));
    // Where a drop at `x` lands, counted among all of the pane's other tabs, drawn or not.
    const indexAt = (x: number): number => {
        const items = remaining();
        const at = dropIndex(items.map((element) => {
            const box = element.getBoundingClientRect();
            return { start: box.left, size: box.width };
        }), x);
        const others = pane.tabs.map((tab) => tab.id)
            .filter((id) => !(payload?.kind === "item" && payload.type === "pane.tab" && id === payload.id));
        const before = others.indexOf(items[at]?.dataset.tab ?? "");
        return before === -1 ? others.length : before;
    };
    const drop = useDropTarget({
        id: `content-tabs.${area}`,
        accepts: (dragged) => dragged.kind === "item"
            ? Array.from({ length: layout.panes[area].tabs.length + 1 }, (_, index) => index)
                .some((index) => router.canDropItem(dragged, area, index))
            : area === "rightPane" && canDropInLocation(dragged, area),
        onOver: (event) => {
            const items = remaining();
            const before = items[dropIndex(items.map((element) => {
                const box = element.getBoundingClientRect();
                return { start: box.left, size: box.width };
            }), event.clientX)];
            const last = items.at(-1);
            setMarker(before !== undefined ? { id: before.dataset.tab!, side: "before" }
                : last !== undefined ? { id: last.dataset.tab!, side: "after" } : undefined);
        },
        onDrop: (dragged, event) => {
            setMarker(undefined);
            const index = indexAt(event.clientX);
            if (dragged.kind === "item") {
                router.dropItem(dragged, area, index);
                return;
            }
            const container = draggedContainer(dragged);
            if (container !== undefined) dispatch({ type: "moveContainer", container, location: "rightPane" });
            else if (dragged.kind === "view") dispatch({ type: "moveView", view: dragged.id, to: { location: "rightPane", index } });
        },
    });
    const browserTab = visibleBrowserTab(layout, rightShown);
    return <div ref={ref} className="switcher" data-variant="pills" data-switcher={area}
        data-drop={drop.over ? "over" : drop.active ? "available" : undefined}
        role="tablist" aria-orientation="horizontal" aria-label={area === "center" ? "Main tabs" : "Pane tabs"}
        onDragOver={drop.props.onDragOver} onDrop={drop.props.onDrop}
        onDragLeave={(event) => {
            drop.props.onDragLeave?.(event);
            if (!(event.relatedTarget instanceof Node && event.currentTarget.contains(event.relatedTarget))) setMarker(undefined);
        }}>
        {leading}
        {drawn.map((tab) => <ContentTab key={tab.id} tab={tab} area={area} title={labels.get(tab.id) ?? tab.container.title}
            active={!suppressActive && pane.activeTab?.id === tab.id && (tab.container.id !== CORE_CONTAINERS.browser || browserTab === tab.id)} marker={marker?.id === tab.id ? marker.side : undefined}
            onClose={() => {
                if (area === "rightPane" && followed !== undefined && chats.get(tab.id)?.agentId === followed.threadId) clearProjectThread();
                router.dispatchLayout({ type: "closeTab", tab: tab.id });
            }} />)}
    </div>;
}

function ContentTab({ tab, area, title, active, marker, onClose }: {
    readonly tab: ResolvedTab;
    readonly title: string;
    readonly area: ContentAreaId;
    readonly active: boolean;
    readonly marker: Marker["side"] | undefined;
    readonly onClose: () => void;
}) {
    const { layout, openMenu } = useWorkbench();
    const router = useRouter();
    const { start } = useDrag();
    const changed = useTabDot(tab.container.id) && !active;
    const destination = area === "center" ? "rightPane" : "center";
    const canMove = router.canDropItem({ type: "pane.tab", id: tab.id }, destination);
    return <span className="switcher-pill" role="presentation" data-active={active} data-changed={changed}>
        <button type="button" className="switcher-item" role="tab" aria-selected={active}
            aria-controls={contentElementId(tab.id)} aria-label={title} title={title} draggable
            data-tab={tab.id} data-container={tab.container.id} data-active={active} data-marker={marker}
            onClick={() => {
                if (area === "rightPane") clearProjectPanel();
                router.dispatchLayout({ type: "activateTab", tab: tab.id });
            }}
            onContextMenu={(event) => {
                event.preventDefault();
                event.stopPropagation();
                const move = { kind: "item" as const, label: area === "center" ? "Move to side pane" : "Move to center",
                    command: area === "center" ? MOVE_TAB_TO_SIDE : MOVE_TAB_TO_CENTER, args: { tab: tab.id }, disabled: !canMove };
                const rest = tabMenu(layout, tab.id, title, undefined, area);
                openMenu([move, { kind: "separator" }, ...rest], { x: event.clientX, y: event.clientY });
            }}
            onDragStart={(event) => start({ kind: "item", type: "pane.tab", id: tab.id }, event)}>
            <ContainerIcon name={tab.container.icon} />
            <span className="switcher-title">{title}</span>
        </button>
        {changed ? <span className="change-dot" role="img" aria-label="Updated" /> : null}
        <button type="button" className="icon-button switcher-close" aria-label={`Close ${title}`}
            title={`Close ${title}`} data-close={tab.id} draggable={false}
            onClick={onClose}><XIcon /></button>
    </span>;
}
