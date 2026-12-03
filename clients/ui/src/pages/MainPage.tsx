import { useRef, useSyncExternalStore } from "react";
import { draftCaptureOwner, subscribeDraftCaptureOwner } from "../composer/draft-capture-owner.ts";
import { ArcShellPage } from "./arc/ArcShellPage.tsx";
import { useRouter } from "./router.tsx";
import { CoveragePage } from "./CoveragePage.tsx";
import { PluginsPage } from "./PluginsPage.tsx";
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
}

export function MainPage({ route, platform, renderContent = true }: MainPageProps) {
    useTrackFinished();
    const owner = useSyncExternalStore(subscribeDraftCaptureOwner, draftCaptureOwner);
    const ownerVisible = route.kind === "home" && (owner === undefined || route.folder === owner.folder);
    const previousHome = useRef<HomeRoute | undefined>(undefined);
    if (route.kind === "home" && ownerVisible) previousHome.current = route;
    const draftRoute = owner?.draftRoute ?? previousHome.current;
    const showHome = previousHome.current !== undefined || owner !== undefined;
    const folder = owner === undefined ? draftRoute?.folder : owner.folder;
    return <>
        {showHome ? <div className="home-retained" hidden={!ownerVisible}><HomePage platform={platform} active={ownerVisible} captureOwner={owner} draftRoute={draftRoute} {...(folder === undefined ? {} : { folder })} /></div> : null}
        {route.kind === "home" ? (ownerVisible ? null : <HomePage platform={platform} active draftRoute={route} {...(route.folder === undefined ? {} : { folder: route.folder })} />) : <OtherPage route={route} renderContent={renderContent} />}
    </>;
}

function OtherPage({ route, renderContent }: { readonly route: Exclude<Route, { readonly kind: "home" }>; readonly renderContent: boolean }) {
    const { navigate } = useRouter();
    switch (route.kind) {
        case "arcTasks":
        case "arcTask":
        case "arcTodos":
        case "arcProjects":
            return <ArcShellPage route={route} onOpenTask={(taskId: string) => navigate({ kind: "arcTask", taskId })} />;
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
        case "settings":
            return <SettingsPage />;
        case "tour":
            return <TourPage />;
        case "coverage":
            return <CoveragePage />;
        case "extension":
            return renderContent ? <ExtensionPage key={route.path} route={route} /> : null;
    }
}
