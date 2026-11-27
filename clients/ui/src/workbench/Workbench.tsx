import { useLayoutEffect, useRef, type ReactNode } from "react";

import { TitleBar } from "../components/TitleBar.tsx";
import { MainPage } from "../pages/MainPage.tsx";
import { useRouter } from "../pages/router.tsx";
import { routeTitle, sameRoute } from "../pages/routes.ts";
import { useActiveSession } from "../session/activeSession.ts";
import { LOCATION_SIZES, MAIN_MIN_WIDTH, type LocationId } from "../layout/model.ts";
import { DropStrip } from "./DropStrip.tsx";
import { useIsShown, useWorkbench } from "./context.tsx";
import { LocationPane } from "./LocationPane.tsx";
import { Sash } from "./Sash.tsx";
import { restoreWindowFill, useWindowFillEscape } from "./WindowFillButton.tsx";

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
    const sidebar = useIsShown("sidebar");
    const rightPane = useIsShown("rightPane");
    const panel = useIsShown("panel");
    const { route } = useRouter();
    const showRightPane = route.kind !== "settings";
    const active = useActiveSession();
    useWindowFillEscape();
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
        <div className="workbench">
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
                    title={routeTitle(route, active)}
                    sidebarShown={sidebar}
                    showRightPaneToggle={showRightPane}
                    {...(onTitleBarHeight === undefined ? {} : { onHeight: onTitleBarHeight })}
                />
                {banner}
                <div className="stage-body">
                    <div className="center" style={{ minWidth: MAIN_MIN_WIDTH }}>
                        <main className="main" aria-label="Main" data-page={route.kind}>
                            <MainPage route={route} platform={platform} />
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
                    {showRightPane && !rightPane ? <DropStrip location="rightPane" /> : null}
                </div>
            </div>
            {rightPane ? (
                <div className="right-pane-slot" hidden={!showRightPane}>
                    {showRightPane ? <SizedSash location="rightPane" direction={-1} /> : null}
                    <LocationPane location="rightPane" />
                </div>
            ) : null}
        </div>
    );
}
