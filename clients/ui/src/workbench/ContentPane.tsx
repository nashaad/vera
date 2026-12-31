import { useEffect, useState, useSyncExternalStore, type Ref } from "react";

import { chatTabs } from "../chat/store.ts";
import { HeaderToggle } from "../components/HeaderToggle.tsx";
import { showToast } from "../overlays/toasts.ts";
import { LOCATION_SIZES, type ContentAreaId } from "../layout/model.ts";
import { GENERIC_PAGE_KIND } from "../pagepane/kinds.ts";
import { HomePage } from "../pages/HomePage.tsx";
import { LibraryPage } from "../pages/LibraryPage.tsx";
import { useRouter } from "../pages/router.tsx";
import { ProjectFollowBar, ProjectTabButtons } from "../projects/ProjectPane.tsx";
import { ProjectPanelMount } from "../projects/ProjectPanelMount.tsx";
import { setProjectThreadResolved, useProjectThreadResolved } from "../projects/record.ts";
import {
    adoptProjectPanelBase, projectPanelFits, projectSessionRole, selectProjectPanel, useFollowedProjectThread,
    useProjectPanel, useProjectView,
} from "../projects/selection.ts";
import { projectThreads, shortProjectSessionId } from "../projects/threadRows.ts";
import { contentElementId } from "./content-id.ts";
import { ContentTabs } from "./ContentTabs.tsx";
import { useWorkbench } from "./context.tsx";
import { canDropInLocation, draggedContainer, useDropTarget, type DropTarget } from "./drag.tsx";
import { PaneContextAction } from "./PaneContextAction.tsx";
import { PaneLauncher } from "./PaneLauncher.tsx";
import { PaneTiles } from "./PaneTiles.tsx";
import { useTabTitle } from "./tab-context.tsx";
import { useWindowFill } from "./WindowFillButton.tsx";
import { isResolvedPageTab } from "../layout/full-page.ts";
import { fullPageShown, libraryShown } from "./state.ts";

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
    const { workbench } = useRouter();
    const libraryShowing = libraryShown(workbench);
    const openProject = useProjectView();
    // The Library covers the project's chat, so the project's tabs and panel wait until the chat is back.
    const projectView = libraryShowing ? undefined : openProject;
    const panelState = useProjectPanel(projectView?.coordinatorId);
    const followed = useFollowedProjectThread();
    const chats = useSyncExternalStore(chatTabs.subscribe, chatTabs.snapshot);
    const activeAgent = pane.activeTab === undefined
        ? undefined
        : chats.get(pane.activeTab.id)?.agentId ?? pane.activeTab.session?.agentId;
    const activeThread = projectView === undefined || activeAgent === undefined
        ? undefined
        : projectThreads(projectView.project).find((thread) => thread.id === activeAgent);
    const threadResolved = useProjectThreadResolved(projectView?.project.id, activeThread?.id);
    const [resolving, setResolving] = useState(false);
    const resolveThread = async (): Promise<void> => {
        if (projectView === undefined || activeThread === undefined || resolving) return;
        setResolving(true);
        const result = await setProjectThreadResolved(projectView.project.id, activeThread.id, true);
        setResolving(false);
        if (!result.ok) showToast(result.reason, "danger");
    };
    // The breadcrumb names the tab's own title, the one the tab strip shows.
    const publishedTitle = useTabTitle(pane.activeTab?.id ?? "");
    const activeThreadTitle = activeThread === undefined
        ? ""
        : publishedTitle ?? chats.get(pane.activeTab?.id ?? "")?.title ?? shortProjectSessionId(activeThread.id);
    const libraryOverCenter = area === "center" && libraryShowing;
    const panelOpen = area === "rightPane" && projectView !== undefined
        && projectPanelFits(panelState, pane.activeTab?.id);
    // A view tab follows the project; a chat belongs only when the project owns its session.
    const belongsToProject = projectView !== undefined
        && (activeAgent === undefined || projectSessionRole(projectView, activeAgent) !== undefined);
    useEffect(() => {
        if (area !== "rightPane" || projectView === undefined || panelState === undefined || panelState.baseTab !== undefined) return;
        adoptProjectPanelBase(projectView.coordinatorId, pane.activeTab?.id);
    }, [area, projectView, panelState, pane.activeTab?.id]);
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
    const fullPage = fullPageShown(workbench);
    // A full page has no strip over it.
    const strip = !(area === "center" && fullPage);
    // A center that holds one tab has nothing to switch between or add to.
    const single = area === "center" && layout.centerLimit === 1
        && pane.tabs.filter((tab) => !isResolvedPageTab(tab)).length <= 1;
    const size = area === "center"
        ? { flex: "1 1 0" }
        : { flex: `0 1 ${layout.locations.rightPane.size}px`, minWidth: LOCATION_SIZES.rightPane.min };
    const projectTabs = area === "rightPane" && projectView !== undefined
        ? <ProjectTabButtons view={projectView} panel={panelState?.panel} activeTab={pane.activeTab?.id} open={panelOpen} />
        : undefined;
    const followBar = area === "rightPane" && projectView !== undefined && belongsToProject && !panelOpen && pane.activeTab !== undefined
        ? <ProjectFollowBar view={projectView} threadId={activeThread?.id} title={activeThreadTitle}
            following={followed?.title ?? "Coordinator"}
            resolved={threadResolved.resolved} resolvedKnown={threadResolved.known} resolving={resolving}
            onResolve={() => void resolveThread()}
            onBack={() => selectProjectPanel(projectView.coordinatorId, "threads", pane.activeTab?.id)} />
        : null;
    return <section ref={paneRef} className="location" data-location={area} data-content-area={area}
        aria-label={area === "center" ? "Main area" : "Right Pane"} style={size}>
        {strip ? <div className="pane-top" data-content-drop-region={area}
            data-content-drop-active={contentDrop?.active ? "true" : undefined} {...contentDrop?.props}>
            {single ? null : <ContentTabs area={area} suppressActive={panelOpen} leading={projectTabs} />}
            {single || fullPage ? null : <PaneLauncher area={area} platform={platform} />}
            <span className="spacer" />
            <PaneContextAction area={area} />
            {area === "rightPane" && !filled && !fullPage ? <HeaderToggle location="rightPane" /> : null}
        </div> : null}
        {followBar}
        <div ref={bodyRef} className="location-body" aria-owns={pane.tabs.map((tab) => contentElementId(tab.id)).join(" ") || undefined}
            data-drop={bodyDrop?.over ? "over" : bodyDrop?.active ? "available" : undefined}
            data-content-drop-region={area} {...bodyDrop?.props}>
            {libraryOverCenter ? <LibraryPage /> : null}
            {pane.tabs.length === 0 && !panelOpen && !libraryOverCenter
                ? area === "center" ? <HomePage platform={platform ?? window.veraDesktop?.platform ?? ""} /> : <PaneTiles area={area} platform={platform} />
                : null}
            {panelOpen && projectView !== undefined && panelState !== undefined
                ? <ProjectPanelMount view={projectView} panel={panelState.panel} activeTab={pane.activeTab?.id} />
                : null}
        </div>
    </section>;
}
