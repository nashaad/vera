import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from "react";

import { chatTabs } from "../chat/store.ts";
import { registerLayoutCommands } from "../commands/layout-commands.ts";
import { registerNavigationCommands } from "../commands/navigation-commands.ts";
import type { LayoutAction } from "../layout/reducer.ts";
import type { CommandRegistry } from "../commands/registry.ts";
import { ArcDraftWarning } from "./arc/ArcDraftWarning.tsx";
import { discardArcDraft } from "./arc/draft-guard.ts";
import { arcNavigationNeedsWarning } from "./arc/guard-navigation.ts";
import { writeStoredSessionRoute } from "./session-storage.ts";
import { rightPaneAllowed, storedWorkbenchSession, type MoveToCenter, type MoveToSide, type WorkbenchAction, type WorkbenchState } from "../workbench/state.ts";
import {
    currentRoute,
    lastSession,
    type Route,
    type RouterAction,
    type SessionRoute,
} from "./routes.ts";

export interface Router {
    readonly commands: CommandRegistry;
    readonly workbench: WorkbenchState;
    readonly getWorkbench: () => WorkbenchState;
    readonly moveContent: (action: MoveToCenter | MoveToSide) => void;
    readonly canMoveContent: (action: MoveToCenter | MoveToSide) => boolean;
    readonly route: Route;
    readonly canBack: boolean;
    readonly canForward: boolean;
    readonly lastSession: SessionRoute | undefined;
    readonly navigate: (route: Route) => void;
    readonly missingRestoredSession: (agentId: string) => void;
}

const RouterContext = createContext<Router | undefined>(undefined);

export function useRouter(): Router {
    const router = useContext(RouterContext);
    if (router === undefined) throw new Error("A page needs a RouterProvider.");
    return router;
}

export interface RouterProviderProps {
    readonly commands: CommandRegistry;
    readonly loaded: boolean;
    readonly workbench: WorkbenchState;
    readonly restoredSessionId: string | undefined;
    readonly dispatchWorkbench: (action: WorkbenchAction) => void;
    readonly getWorkbench: () => WorkbenchState;
    readonly proposeWorkbench: (action: WorkbenchAction) => WorkbenchState;
    readonly layoutDispatch: (action: LayoutAction) => void;
    readonly children: ReactNode;
}

export function RouterProvider({ commands, layoutDispatch, loaded, workbench, restoredSessionId, dispatchWorkbench, getWorkbench, proposeWorkbench, children }: RouterProviderProps) {
    const restored = useRef<string | undefined>(undefined);
    const initialized = useRef(false);
    if (loaded && !initialized.current) {
        initialized.current = true;
        restored.current = restoredSessionId;
    }
    const entries = useSyncExternalStore(chatTabs.subscribe, chatTabs.snapshot, chatTabs.snapshot);
    const rightAllowed = useRef(rightPaneAllowed(workbench));
    rightAllowed.current = rightPaneAllowed(workbench);
    const [pending, setPending] = useState<WorkbenchAction | undefined>();
    const apply = useCallback((action: WorkbenchAction) => {
        if (action.type === "router" && action.action.type === "navigate") restored.current = undefined;
        dispatchWorkbench(action);
    }, [dispatchWorkbench]);
    const request = useCallback((action: WorkbenchAction) => {
        const proposed = proposeWorkbench(action);
        const current = getWorkbench();
        if (proposed === current) return;
        if (arcNavigationNeedsWarning(current.router, proposed.router)) {
            setPending(action);
            return;
        }
        apply(action);
    }, [apply, getWorkbench, proposeWorkbench]);
    const navigate = useCallback((action: RouterAction) => request({ type: "router", action }), [request]);
    const moveContent = useCallback((action: MoveToCenter | MoveToSide) => request(action), [request]);
    const canMoveContent = useCallback((action: MoveToCenter | MoveToSide) => proposeWorkbench(action) !== getWorkbench(), [getWorkbench, proposeWorkbench]);
    useEffect(() => registerLayoutCommands(commands, layoutDispatch, undefined, () => rightAllowed.current), [commands, layoutDispatch]);
    useEffect(() => registerNavigationCommands(commands, navigate), [commands, navigate]);
    useEffect(() => {
        if (!loaded) return;
        const route = currentRoute(workbench.router);
        writeStoredSessionRoute(storedWorkbenchSession(workbench));
        if (restored.current !== undefined && (route.kind !== "session" || route.agentId !== restored.current)) restored.current = undefined;
    }, [loaded, workbench]);
    const missingRestoredSession = useCallback((agentId: string) => {
        if (restored.current !== agentId) return;
        restored.current = undefined;
        dispatchWorkbench({ type: "router", action: { type: "reset" } });
    }, [dispatchWorkbench]);
    const router = useMemo<Router>(() => ({
        commands,
        workbench,
        getWorkbench,
        moveContent,
        canMoveContent,
        route: currentRoute(workbench.router),
        canBack: proposeWorkbench({ type: "router", action: { type: "back" } }) !== getWorkbench(),
        canForward: proposeWorkbench({ type: "router", action: { type: "forward" } }) !== getWorkbench(),
        lastSession: lastSession(workbench.router),
        navigate: (route) => navigate({ type: "navigate", route }),
        missingRestoredSession,
    }), [commands, workbench, getWorkbench, proposeWorkbench, moveContent, canMoveContent, missingRestoredSession, navigate, entries]);
    return <RouterContext.Provider value={router}>
        {children}
        {pending === undefined ? null : <ArcDraftWarning title="Leave task?" onCancel={() => setPending(undefined)} onDiscard={() => {
            const proposed = proposeWorkbench(pending);
            const current = getWorkbench();
            if (proposed === current) {
                setPending(undefined);
                return;
            }
            if (arcNavigationNeedsWarning(current.router, proposed.router) && !discardArcDraft()) return;
            setPending(undefined);
            apply(pending);
        }} />}
    </RouterContext.Provider>;
}
