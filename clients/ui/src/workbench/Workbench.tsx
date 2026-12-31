import { useCallback, useLayoutEffect, useRef, useState, type ReactNode } from "react";

import { TitleBar } from "../components/TitleBar.tsx";
import { ArcTaskTitleContext } from "../pages/arc/task/ArcTaskTitleContext.ts";
import { useRouter } from "../pages/router.tsx";
import { ProjectViewSync } from "../projects/ProjectViewSync.tsx";
import { routeTitle, sameRoute, shortTaskId } from "../pages/routes.ts";
import { useActiveSession } from "../session/activeSession.ts";
import { LOCATION_SIZES, MAIN_MIN_WIDTH, type LocationId } from "../layout/model.ts";
import { CenterContentTitle, ContentMoveCommands } from "./ContentControls.tsx";
import { ContentPane } from "./ContentPane.tsx";
import { DropStrip } from "./DropStrip.tsx";
import { LiveContent } from "./LiveContent.tsx";
import { useIsShown, useWorkbench } from "./context.tsx";
import { LocationPane } from "./LocationPane.tsx";
import { Sash } from "./Sash.tsx";
import { fullPageShown, rightPaneAllowed } from "./state.ts";
import { restoreWindowFill, useWindowFill, useWindowFillEscape } from "./WindowFillButton.tsx";
import { reconcileWindowFill } from "./window-fill.ts";
import { useContentDropTarget } from "./useContentDrop.ts";

function SizedSash({ location, direction }: { readonly location: LocationId; readonly direction: 1 | -1 }) {
    const { layout, dispatch } = useWorkbench();
    const { min, max, initial } = LOCATION_SIZES[location];
    return (
        <Sash
            orientation={location === "panel" ? "horizontal" : "vertical"}
            label={location}
            value={layout.locations[location].size}
            min={min}
            max={max}
            direction={direction}
            onResize={(size) => dispatch({ type: "resizeLocation", location, size })}
            onReset={() => dispatch({ type: "resizeLocation", location, size: initial })}
        />
    );
}

export interface WorkbenchProps {
    readonly platform: string;
    // Drawn under the main header, above the main area.
    readonly banner?: ReactNode;
    readonly onTitleBarHeight?: (height: number) => void;
}

export function Workbench({ platform, banner, onTitleBarHeight }: WorkbenchProps) {
    const { layout } = useWorkbench();
    const sidebar = useIsShown("sidebar");
    const rightPane = useIsShown("rightPane");
    const panel = useIsShown("panel");
    const { route, workbench } = useRouter();
    const filled = useWindowFill();
    const showRightPane = rightPaneAllowed(workbench);
    const active = useActiveSession();
    const [root, setRoot] = useState<HTMLDivElement | null>(null);
    const [center, setCenter] = useState<HTMLElement | null>(null);
    const [titlebar, setTitlebar] = useState<HTMLElement | null>(null);
    const [rightBody, setRightBody] = useState<HTMLDivElement | null>(null);
    const [rightFrame, setRightFrame] = useState<HTMLElement | null>(null);
    const centerDrop = useContentDropTarget("content.center", "center", !filled);
    const rightDrop = useContentDropTarget("content.rightPane", "rightHeader", rightPane && showRightPane);
    const [arcTitle, setArcTitle] = useState<{ taskId: string; title: string }>();
    const updateArcTitle = useCallback((taskId: string, title: string) => setArcTitle({ taskId, title }), []);
    const arcFallback = route.kind === "arcTask" ? shortTaskId(route.taskId) : "";
    const arcTaskId = route.kind === "arcTask" ? route.taskId : undefined;
    useLayoutEffect(() => setArcTitle(undefined), [arcTaskId]);
    useWindowFillEscape();
    useLayoutEffect(() => reconcileWindowFill(layout), [layout, filled]);
    const previousPage = useRef(route);
    useLayoutEffect(() => {
        if (route.kind === "settings") return;
        const previous = previousPage.current;
        if (!sameRoute(previous, route) && (previous.kind !== "session" || route.kind !== "session")) {
            restoreWindowFill();
        }
        previousPage.current = route;
    }, [route]);
    return (
        <ArcTaskTitleContext.Provider value={updateArcTitle}><div className="workbench" ref={setRoot}>
            <ContentMoveCommands />
            <ProjectViewSync />
            {sidebar ? (
                <>
                    <LocationPane location="sidebar" />
                    <SizedSash location="sidebar" direction={1} />
                </>
            ) : (
                <DropStrip location="sidebar" />
            )}
            <div className="stage" style={{ minWidth: MAIN_MIN_WIDTH }}>
                <TitleBar
                    title={<CenterContentTitle title={layout.panes.center.activeTab === undefined ? "Main" : route.kind === "arcTask" ? (arcTitle?.taskId === route.taskId ? arcTitle.title : arcFallback) : routeTitle(route, active)} />}
                    sidebarShown={sidebar}
                    showChatControls={!fullPageShown(workbench)}
                    dropTarget={centerDrop}
                    onElement={setTitlebar}
                    {...(onTitleBarHeight === undefined ? {} : { onHeight: onTitleBarHeight })}
                />
                {banner ? <div className="center-banner" data-content-drop-region="center" {...centerDrop.props}>{banner}</div> : null}
                <div className="stage-body">
                    <div className="center" style={{ minWidth: MAIN_MIN_WIDTH }}>
                        <main className="main" aria-label="Main" data-page={route.kind}>
                            <ContentPane area="center" bodyRef={setCenter} contentDrop={centerDrop} platform={platform} />
                        </main>
                        {panel ? (
                            <>
                                <SizedSash location="panel" direction={-1} />
                                <LocationPane location="panel" />
                            </>
                        ) : (
                            <DropStrip location="panel" />
                        )}
                    </div>
                </div>
            </div>
            {rightPane ? (
                <div className="right-pane-slot" hidden={!showRightPane}>
                    {showRightPane ? <SizedSash location="rightPane" direction={-1} /> : null}
                    <ContentPane area="rightPane" bodyRef={setRightBody} paneRef={setRightFrame} contentDrop={rightDrop} platform={platform} />
                </div>
            ) : null}
            <LiveContent root={root} center={center} rightPane={rightBody} rightVisible={showRightPane}
                titlebar={titlebar} rightFrame={rightFrame} centerDrop={centerDrop} rightDrop={rightDrop} platform={platform} />
        </div></ArcTaskTitleContext.Provider>
    );
}
