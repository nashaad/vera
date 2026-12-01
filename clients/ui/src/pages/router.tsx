import { createContext, useCallback, useContext, useEffect, useMemo, useReducer, useRef, useState, type ReactNode } from "react";

import { registerLayoutCommands } from "../commands/layout-commands.ts";
import { registerNavigationCommands } from "../commands/navigation-commands.ts";
import type { LayoutAction } from "../layout/reducer.ts";
import type { CommandRegistry } from "../commands/registry.ts";
import { ArcDraftWarning } from "./arc/ArcDraftWarning.tsx";
import { discardArcDraft } from "./arc/draft-guard.ts";
import { arcNavigationNeedsWarning } from "./arc/guard-navigation.ts";
import {
    canGoBack,
    canGoForward,
    currentRoute,
    INITIAL_ROUTER,
    initialRouterState,
    lastSession,
    parseSessionRoute,
    reduceRouter,
    serializeSessionRoute,
    SESSION_ROUTE_STORAGE_KEY,
    type Route,
    type RouterAction,
    type SessionRoute,
} from "./routes.ts";

export interface Router {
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

function readStoredSessionRoute(): SessionRoute | undefined {
    if (typeof window === "undefined") return undefined;
    try {
        return parseSessionRoute(window.sessionStorage.getItem(SESSION_ROUTE_STORAGE_KEY));
    } catch {
        return undefined;
    }
}

function writeStoredSessionRoute(route: Route): void {
    if (typeof window === "undefined") return;
    try {
        const value = serializeSessionRoute(route);
        if (value === undefined) window.sessionStorage.removeItem(SESSION_ROUTE_STORAGE_KEY);
        else window.sessionStorage.setItem(SESSION_ROUTE_STORAGE_KEY, value);
    } catch {}
}

export interface RouterProviderProps {
    readonly commands: CommandRegistry;
    readonly layoutDispatch: (action: LayoutAction) => void;
    readonly children: ReactNode;
}

// Back, forward and the page commands all go through the same reducer.
export function RouterProvider({ commands, layoutDispatch, children }: RouterProviderProps) {
    const restoredSessionId = useRef<string | undefined>(undefined);
    const [state, dispatch] = useReducer(reduceRouter, INITIAL_ROUTER, () => {
        const route = readStoredSessionRoute();
        restoredSessionId.current = route?.agentId;
        return initialRouterState(route);
    });
    const routeRef = useRef(currentRoute(state));
    const stateRef = useRef(state);
    const [pending, setPending] = useState<RouterAction | undefined>();
    routeRef.current = currentRoute(state);
    stateRef.current = state;
    const apply = useCallback((action: RouterAction) => {
        if (action.type === "navigate") restoredSessionId.current = undefined;
        dispatch(action);
    }, []);
    const navigate = useCallback((action: RouterAction) => {
        if (arcNavigationNeedsWarning(stateRef.current, action)) {
            setPending(action);
            return;
        }
        apply(action);
    }, [apply]);
    useEffect(() => registerLayoutCommands(commands, layoutDispatch, undefined, () => routeRef.current.kind !== "settings"), [commands, layoutDispatch]);
    useEffect(() => registerNavigationCommands(commands, navigate), [commands, navigate]);
    useEffect(() => {
        const route = currentRoute(state);
        writeStoredSessionRoute(route);
        if (restoredSessionId.current !== undefined
            && (route.kind !== "session" || route.agentId !== restoredSessionId.current)) {
            restoredSessionId.current = undefined;
        }
    }, [state]);
    const missingRestoredSession = useCallback((agentId: string) => {
        if (restoredSessionId.current !== agentId) return;
        restoredSessionId.current = undefined;
        dispatch({ type: "reset" });
    }, []);
    const router = useMemo<Router>(() => ({
        route: currentRoute(state),
        canBack: canGoBack(state),
        canForward: canGoForward(state),
        lastSession: lastSession(state),
        navigate: (route) => navigate({ type: "navigate", route }),
        missingRestoredSession,
    }), [state, missingRestoredSession, navigate]);
    return <RouterContext.Provider value={router}>
        {children}
        {pending === undefined ? null : <ArcDraftWarning title="Leave task?" onCancel={() => setPending(undefined)} onDiscard={() => {
            if (!discardArcDraft()) return;
            setPending(undefined);
            apply(pending);
        }} />}
    </RouterContext.Provider>;
}
