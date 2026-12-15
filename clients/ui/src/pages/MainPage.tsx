import { CatalogNavigation } from "./arc/CatalogPage.tsx";
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { draftCaptureOwner, subscribeDraftCaptureOwner } from "../composer/draft-capture-owner.ts";
import { NAVIGATION_COMMANDS } from "../commands/navigation-commands.ts";
import { ArcRecordSheet } from "./arc/ArcRecordSheet.tsx";
import { TaskScopeContext } from "./arc/ScopedTaskLink.tsx";
import { ArcShellPage } from "./arc/ArcShellPage.tsx";
import { useRouter } from "./router.tsx";
import { CoveragePage } from "./CoveragePage.tsx";
import { PluginsPage } from "./PluginsPage.tsx";
import { PluginDetailPage } from "./PluginDetailPage.tsx";
import { DevicesPage } from "./DevicesPage.tsx";
import { ExtensionPage } from "./ExtensionPage.tsx";
import { HomePage } from "./HomePage.tsx";
import type { HomeRoute, Route } from "./routes.ts";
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
}

export function MainPage({ route, platform, renderContent = true, standaloneTask = false, visible = true }: MainPageProps) {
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
        {route.kind === "home" ? (ownerVisible ? null : <HomePage platform={platform} active={visible} draftRoute={route} {...(route.folder === undefined ? {} : { folder: route.folder })} />) : <OtherPage route={route} renderContent={renderContent} standaloneTask={standaloneTask} visible={visible} />}
    </>;
}

function OtherPage({ route, renderContent, standaloneTask, visible }: { readonly route: Exclude<Route, { readonly kind: "home" }>; readonly renderContent: boolean; readonly standaloneTask: boolean; readonly visible: boolean }) {
    const { navigate } = useRouter();
    switch (route.kind) {
        case "arcTasks":
        case "arcTask":
        case "arcTodos":
        case "arcProjects":
            return <DesktopArc route={route} standaloneTask={standaloneTask} />;
        case "work":
            return <WorkPage />;
        case "session":
            return renderContent ? <SessionPage key={route.agentId} route={route} /> : null;
        case "search":
            return <SearchPage />;
        case "workspace":
            return <WorkspacePage key={route.folder} route={route} />;
        case "devices":
            return <DevicesPage />;
        case "customize":
            return <PluginsPage />;
        case "plugin":
            return <PluginDetailPage id={route.id} />;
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

function DesktopArc({ route, standaloneTask }: { route: Route; standaloneTask: boolean }) {
    const { navigate, commands, canBack } = useRouter();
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
        navigate({ kind: "arcTasks", savedFilterId, criteria, showSaved, recent });
    };
    const viewing = route.kind === "arcTask";
    const wasViewing = useRef(viewing);
    useEffect(() => {
        if (wasViewing.current && !viewing) {
            document.dispatchEvent(new Event("arc-record-closed"));
            const original = trigger.current;
            const target = original?.isConnected && original !== document.body ? original
                : Array.from(document.querySelectorAll<HTMLElement>("[data-arc-task]")).find((node) => node.dataset.arcTask === openedId.current);
            target?.focus();
        }
        wasViewing.current = viewing;
    }, [viewing]);
    return <CatalogNavigation.Provider value={navigate}><TaskScopeContext.Provider value={(scope) => navigate({ kind: "arcTasks", scope })}>
        {viewing && standaloneTask ? <ArcShellPage route={route} onOpenTask={open} onOpenTasks={list} /> : <>
        <div style={{ display: "contents" }} inert={viewing || undefined} aria-hidden={viewing || undefined}>
            <ArcShellPage key={revision} route={previous.current} onOpenTasks={list} onOpenTask={open} />
        </div>
        {viewing && <ArcRecordSheet title="Task" close={() => canBack ? commands.execute(NAVIGATION_COMMANDS.back) : list()}>
            <ArcShellPage route={route} onOpenTask={open} onOpenTasks={list} />
        </ArcRecordSheet>}
        </>}
    </TaskScopeContext.Provider></CatalogNavigation.Provider>;
}
