import { useEffect, useMemo, useState } from "react";

import { DISCOVER_PAGE_PATH } from "../../../extensions/discover/placement.ts";
import { BrowserSync } from "./browser/BrowserSync.tsx";
import { BrowserToolsStatus } from "./browser/BrowserToolsNotice.tsx";
import { recordVisit } from "./browser/history.ts";
import { recordRecent } from "./browser/recents.ts";
import { ChatCommands } from "./chat/ChatCommands.tsx";
import { ChatSync } from "./chat/ChatSync.tsx";
import { PageCommands } from "./commands/PageCommands.tsx";
import { SessionWindowCommands } from "./commands/SessionWindowCommands.tsx";
import { ExtensionSystemContext, useDesktopExtensions } from "./extensions/useDesktopExtensions.tsx";
import { WindowFind } from "./find/WindowFind.tsx";
import { HostBanner } from "./components/HostBanner.tsx";
import { useLayout } from "./layout/useLayout.ts";
import { PageLinksProvider } from "./pagepane/PageLinks.tsx";
import { PagePaneSync } from "./pagepane/PagePaneSync.tsx";
import { pageKindId } from "./pagepane/kinds.ts";
import { usePageServerPanes } from "./pagepane/usePageServerPanes.ts";
import { Overlays } from "./overlays/Overlays.tsx";
import { createArcSource } from "./pages/arc/arc-source.ts";
import { ArcSourcesProvider } from "./pages/arc/sources.tsx";
import { CutShortContext } from "./pages/CutShortGroup.tsx";
import { ProviderWizard } from "./pages/settings/ProviderWizard.tsx";
import { currentRoute } from "./pages/routes.ts";
import { RouterProvider, useRouter } from "./pages/router.tsx";
import { QuitWarning } from "./session/QuitWarning.tsx";
import { OpenItems } from "./session/OpenItems.tsx";
import { ReopenSession } from "./session/ReopenSession.tsx";
import { SessionEvidenceReporter } from "./session/SessionEvidence.tsx";
import { SessionShownReporter } from "./session/SessionShownReporter.tsx";
import { SubagentCommands } from "./subagents/SubagentCommands.tsx";
import { SubagentsSync } from "./subagents/SubagentsSync.tsx";
import { bannerFor } from "./state/connection.ts";
import { OutputLog } from "./state/outputLog.ts";
import { hiddenCommands, unavailableContainers } from "./state/surfaces.ts";
import { useDesktopFlagsLoaded } from "./state/useDesktopFlags.ts";
import { useCutShort } from "./state/useCutShort.ts";
import { useHostConnection } from "./state/useHostConnection.ts";
import { useVisibility, useWindowEvidence } from "./state/useSurfaces.ts";
import { ViewEnvContext } from "./views/env.tsx";
import { Workbench } from "./workbench/Workbench.tsx";
import { WorkbenchProvider, type WorkbenchProviderProps } from "./workbench/WorkbenchProvider.tsx";

function reportTitleBarHeight(height: number): void {
    window.veraDesktop?.setTitleBarHeight(height);
}

function GuardedWorkbenchProvider(props: Omit<WorkbenchProviderProps, "dispatch">) {
    const { dispatchLayout } = useRouter();
    return <WorkbenchProvider {...props} dispatch={dispatchLayout} />;
}

export function App() {
    useEffect(() => window.veraDesktop?.onEvent((event) => {
        if (event.type === "browser_loaded") {
            recordRecent({ kind: "browser", target: event.url, title: event.title });
            recordVisit(event.url, event.title);
        }
    }), []);
    const [arcSources] = useState(() => {
        const bridge = window.veraDesktop;
        if (typeof bridge?.arc !== "function") return {};
        const arc = createArcSource(bridge);
        return { arc, todos: arc, savedFilters: arc };
    });
    const [log] = useState(() => new OutputLog());
    const { state, reconnect, answer, refreshSessions, refreshApprovalDefault, showMoreSessions, listAgents, getWorkRows, backgroundCommands } = useHostConnection(log);
    useWindowEvidence(state, log);
    const cutShort = useCutShort(state.phase === "attached", window.veraDesktop, listAgents);
    const visible = useVisibility();
    const unavailable = useMemo(() => {
        const hidden = new Set(unavailableContainers(visible));
        if (!visible.discover) hidden.add(pageKindId(DISCOVER_PAGE_PATH));
        return hidden;
    }, [visible]);
    const { pageServer, pageServerFailure, kinds: pageKinds, suspended, generation } = usePageServerPanes(state.phase === "attached" && state.identity !== undefined ? state.ready : undefined);
    const { loaded: layoutLoaded, layout, workbench, restoredSessionId, dispatchWorkbench, getWorkbench, proposeWorkbench, run, commands } = useLayout(unavailable, pageKinds);
    const rightPaneEmpty = layout.locations.rightPane.all.length === 0;
    const panelEmpty = layout.locations.panel.all.length === 0;
    const hidden = useMemo(
        () => hiddenCommands(visible, { rightPane: rightPaneEmpty, panel: panelEmpty }),
        [visible, rightPaneEmpty, panelEmpty],
    );
    // The palette and slash menu read the registry; the shell rebuilds its menus from the same set.
    useEffect(() => {
        commands.setHidden(hidden);
        window.veraDesktop?.reportHiddenCommands([...hidden]);
    }, [commands, hidden]);
    const extensions = useDesktopExtensions(commands);
    const flagsLoaded = useDesktopFlagsLoaded();
    const loaded = layoutLoaded && flagsLoaded;
    const environment = useMemo(
        () => ({ connection: state, log, refreshSessions, refreshApprovalDefault, showMoreSessions, listAgents, getWorkRows, backgroundCommands }),
        [state, log, refreshSessions, refreshApprovalDefault, showMoreSessions, listAgents, getWorkRows, backgroundCommands],
    );
    const platform = window.veraDesktop?.platform ?? "";

    const [firstRun, setFirstRun] = useState(false);
    useEffect(() => {
        const bridge = window.veraDesktop;
        if (state.phase !== "attached" || bridge === undefined) return;
        let live = true;
        void bridge.listProviders().then((result) => {
            if (live && result.ok && result.needsSetup) setFirstRun(true);
        });
        return () => { live = false; };
    }, [state.phase]);
    const banner = bannerFor(state);
    const route = currentRoute(workbench.router);
    const center = workbench.layout.panes.center.tabs.find((tab) => tab.id === workbench.layout.panes.center.active);
    const centerPage = center !== undefined && center.item === undefined && route.kind === "extension" ? route.path : undefined;
    return (
        <CutShortContext.Provider value={cutShort}>
        <ArcSourcesProvider sources={arcSources}>
        <RouterProvider commands={commands} loaded={layoutLoaded} workbench={workbench} restoredSessionId={restoredSessionId} dispatchWorkbench={dispatchWorkbench} getWorkbench={getWorkbench} proposeWorkbench={proposeWorkbench}>
            <GuardedWorkbenchProvider layout={layout} run={run} hidden={hidden} centerPage={centerPage}>
            <PageLinksProvider pageServer={pageServer} pageServerFailure={pageServerFailure} suspended={suspended} generation={generation}>
            <ViewEnvContext.Provider value={environment}>
            <ExtensionSystemContext.Provider value={extensions}>
                <div className="app" data-platform={platform} data-sessions={state.sessions}>
                    {loaded ? (
                        <Workbench
                            platform={platform}
                            banner={banner !== undefined ? (
                                <HostBanner banner={banner} onAnswer={answer} onReconnect={reconnect} />
                            ) : null}
                            {...(platform === "darwin" ? { onTitleBarHeight: reportTitleBarHeight } : {})}
                        />
                    ) : <div className="workbench" />}
                    <BrowserToolsStatus />
                    {firstRun ? <ProviderWizard firstRun mode="page" onClose={() => setFirstRun(false)} /> : null}
                    <Overlays commands={commands} />
                    <WindowFind commands={commands} />
                    <SessionWindowCommands commands={commands} />
                    <PageCommands commands={commands} />
                    <ChatCommands commands={commands} />
                    <SubagentCommands commands={commands} />
                    {loaded ? <BrowserSync /> : null}
                    {loaded ? <ChatSync /> : null}
                    {loaded ? <OpenItems /> : null}
                    {loaded ? <SubagentsSync /> : null}
                    {loaded ? <PagePaneSync /> : null}
                    <SessionEvidenceReporter />
                    <SessionShownReporter />
                    <ReopenSession />
                    <QuitWarning listAgents={listAgents} />
                </div>
            </ExtensionSystemContext.Provider>
            </ViewEnvContext.Provider>
            </PageLinksProvider>
            </GuardedWorkbenchProvider>
        </RouterProvider>
        </ArcSourcesProvider>
        </CutShortContext.Provider>
    );
}
