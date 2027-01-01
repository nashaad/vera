import { CatalogNavigation } from "./arc/CatalogPage.tsx";
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { draftCaptureOwner, subscribeDraftCaptureOwner } from "../composer/draft-capture-owner.ts";
import { NAVIGATION_COMMANDS } from "../commands/navigation-commands.ts";
import { ArcRecordSheet } from "./arc/ArcRecordSheet.tsx";
import { TaskScopeContext } from "./arc/ScopedTaskLink.tsx";
import { ArcShellPage } from "./arc/ArcShellPage.tsx";
import { SteadyTask } from "./arc/SteadyTask.tsx";
import type { TaskPreviewTarget } from "./arc/use-task-opening.ts";
import { previewedTaskId } from "../layout/preview.ts";
import { useRouter } from "./router.tsx";
import { CoveragePage } from "./CoveragePage.tsx";
import { LibraryPage } from "./LibraryPage.tsx";
import { PluginsPage } from "./PluginsPage.tsx";
import { PluginDetailPage } from "./PluginDetailPage.tsx";
import { DevicesPage } from "./DevicesPage.tsx";
import { ExtensionPage } from "./ExtensionPage.tsx";
import { HomePage } from "./HomePage.tsx";
import type { ArcListRoute, HomeRoute, Route } from "./routes.ts";
import { ProjectsPage } from "./ProjectsPage.tsx";
import { SearchPage } from "./SearchPage.tsx";
import { SessionPage } from "./SessionPage.tsx";
import { SettingsPage } from "./SettingsPage.tsx";
import { TourPage } from "./TourPage.tsx";
import { WorkPage } from "./WorkPage.tsx";
import { WorkspacePage } from "./WorkspacePage.tsx";
import { useTrackFinished } from "../state/finished.ts";

export interface MainPageProps {
    readonly route: Route;
    readonly platform: string;
    readonly renderContent?: boolean;
    readonly standaloneTask?: boolean;
    readonly visible?: boolean;
    // The right-pane tab that shows this page; its Arc lists replace its route in place.
    readonly tabId?: string;
}

export function MainPage({ route, platform, renderContent = true, standaloneTask = false, visible = true, tabId }: MainPageProps) {
    useTrackFinished();
    const owner = useSyncExternalStore(subscribeDraftCaptureOwner, draftCaptureOwner);
    const ownerVisible = visible && route.kind === "home" && (owner === undefined || route.folder === owner.folder);
    const previousHome = useRef<HomeRoute | undefined>(undefined);
    if (route.kind === "home" && ownerVisible) previousHome.current = route;
    const draftRoute = owner?.draftRoute ?? previousHome.current;
    const showHome = previousHome.current !== undefined || owner !== undefined;
    const folder = owner === undefined ? draftRoute?.folder : owner.folder;
    return <>
        {showHome ? <div className="home-retained" hidden={!ownerVisible}><HomePage platform={platform} active={ownerVisible} captureOwner={owner} draftRoute={draftRoute} {...(folder === undefined ? {} : { folder })} /></div> : null}
        {route.kind === "home" ? (ownerVisible ? null : <HomePage platform={platform} active={visible} draftRoute={route} {...(route.folder === undefined ? {} : { folder: route.folder })} />) : <OtherPage route={route} renderContent={renderContent} standaloneTask={standaloneTask} visible={visible} tabId={tabId} />}
    </>;
}

function OtherPage({ route, renderContent, standaloneTask, visible, tabId }: { readonly route: Exclude<Route, { readonly kind: "home" }>; readonly renderContent: boolean; readonly standaloneTask: boolean; readonly visible: boolean; readonly tabId?: string }) {
    const { navigate } = useRouter();
    switch (route.kind) {
        case "arcHome":
        case "arcTasks":
        case "arcTask":
        case "arcTodos":
        case "arcProjects":
            return <DesktopArc route={route} standaloneTask={standaloneTask} tabId={tabId} />;
        case "work":
            return <WorkPage />;
        case "projects":
            return <ProjectsPage visible={visible} />;
        case "session":
            return renderContent ? <SessionPage key={route.agentId} route={route} /> : null;
        case "search":
            return <SearchPage />;
        case "workspace":
            return <WorkspacePage key={route.folder} route={route} />;
        case "devices":
            return <DevicesPage />;
        case "customize":
            return <PluginsPage visible={visible} />;
        case "library":
            return <LibraryPage />;
        case "plugin":
            return <PluginDetailPage id={route.id} visible={visible} />;
        case "settings":
            return <SettingsPage visible={visible} />;
        case "tour":
            return <TourPage />;
        case "coverage":
            return <CoveragePage />;
        case "extension":
            return renderContent ? <ExtensionPage key={route.path} route={route} /> : null;
    }
}

function DesktopArc({ route, standaloneTask, tabId }: { route: Route; standaloneTask: boolean; tabId?: string }) {
    const { navigate, visitArc, commands, canBack, workbench, dispatchLayout, canPreviewTask } = useRouter();
    const visit = (target: ArcListRoute) => visitArc(target, tabId);
    const previous = useRef<Route>({ kind: "arcTasks" });
    if (route.kind !== "arcTask") previous.current = route;
    const trigger = useRef<HTMLElement | null>(null);
    const openedId = useRef("");
    const open = (taskId: string) => {
        if (route.kind !== "arcTask") trigger.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
        openedId.current = taskId;
        navigate({ kind: "arcTask", taskId });
    };
    const [revision, setRevision] = useState(0);
    const list = (savedFilterId?: number, criteria?: import("./arc/TaskFilters.tsx").ArcTaskListOptions, showSaved?: boolean, recent?: boolean) => {
        setRevision((value) => value + 1);
        visit({ kind: "arcTasks", savedFilterId, criteria, showSaved, recent });
    };
    // A list that is itself in the right pane would cover itself with the task, so it opens tasks the usual way.
    const taskPreview: TaskPreviewTarget = {
        shown: previewedTaskId(workbench.layout),
        open: (taskId) => {
            if (!canPreviewTask(taskId)) return false;
            dispatchLayout({ type: "previewTask", taskId });
            return true;
        },
    };
    const viewing = route.kind === "arcTask";
    const wasViewing = useRef(viewing);
    useEffect(() => {
        if (wasViewing.current && !viewing) {
            document.dispatchEvent(new Event("arc-record-closed"));
            const original = trigger.current;
            const target = original?.isConnected && original !== document.body ? original
                : Array.from(document.querySelectorAll<HTMLElement>("[data-arc-task]")).find((node) => node.dataset.arcTask === openedId.current && node.closest("[hidden]") === null);
            target?.focus();
        }
        wasViewing.current = viewing;
    }, [viewing]);
    // Projects and epics stay in the center tab, so the list they opened from is kept.
    const openCatalog = tabId === undefined ? visit : navigate;
    return <CatalogNavigation.Provider value={openCatalog}><TaskScopeContext.Provider value={(scope) => navigate({ kind: "arcTasks", scope })}>
        {viewing && standaloneTask ? <SteadyTask taskId={route.taskId}>{(taskId) => <ArcShellPage route={{ kind: "arcTask", taskId }} onOpenTask={open} onOpenTasks={list} visit={visit} />}</SteadyTask> : <>
        <div style={{ display: "contents" }} inert={viewing || undefined} aria-hidden={viewing || undefined}>
            <ArcShellPage taskListRevision={revision} route={previous.current} onOpenTasks={list} onOpenTask={open} {...(tabId === undefined ? { taskPreview } : {})} fullPage={tabId === undefined} visit={visit} />
        </div>
        {viewing && <ArcRecordSheet title="Task" close={() => canBack ? commands.execute(NAVIGATION_COMMANDS.back) : list()}>
            <ArcShellPage route={route} onOpenTask={open} onOpenTasks={list} visit={visit} />
        </ArcRecordSheet>}
        </>}
    </TaskScopeContext.Provider></CatalogNavigation.Provider>;
}
