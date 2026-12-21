import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";

import { ArcBoardPagination } from "./ArcBoard.tsx";
import type { ArcPage, ArcPageController, ArcPageState } from "./page-controller.ts";
import type { ArcData } from "./types.ts";
import { createVisibilitySource, pageAndWindowVisibility, type RouteVisibility, type VisibilitySource } from "./visibility-source.ts";

// Set around an Arc page that stays mounted while another one is on screen. Null when the page is always shown.
export const ArcPageShownContext = createContext<RouteVisibility | null>(null);

let sharedVisibility: VisibilitySource | null = null;
let visibilityUsers = 0;

// Lists poll only while this says they are visible.
export function useArcPageVisibility(): VisibilitySource | null {
    const page = useContext(ArcPageShownContext);
    const window = useWindowVisibility();
    return useMemo(() => page && window ? pageAndWindowVisibility(page, window) : window, [page, window]);
}

function useWindowVisibility(): VisibilitySource | null {
    const [visibility, setVisibility] = useState<VisibilitySource | null>(null);
    useEffect(() => {
        if (sharedVisibility === null) {
            const bridge = window.veraDesktop;
            sharedVisibility = createVisibilitySource(
                { getSnapshot: () => true, subscribe: () => () => {} },
                {
                    getWindowShown: () => bridge?.getWindowShown?.(),
                    onEvent: (listener) => bridge?.onEvent?.(listener) ?? (() => {}),
                },
            );
        }
        const source = sharedVisibility;
        visibilityUsers += 1;
        setVisibility(source);
        return () => {
            visibilityUsers -= 1;
            if (visibilityUsers === 0) {
                source.dispose();
                sharedVisibility = null;
            }
        };
    }, []);
    return visibility;
}

// Calls back each time the page comes back on screen, not when it first opens.
export function useOnShownAgain(visibility: VisibilitySource | null, onShown: () => void): void {
    const latest = useRef(onShown);
    latest.current = onShown;
    useEffect(() => visibility?.subscribe(() => {
        if (visibility.isVisible()) latest.current();
    }), [visibility]);
}

export function useArcList<Item, Query>(controller: ArcPageController<Item, Query>, active: boolean): ArcPageState<Item, Query> {
    const subscribe = useCallback((listener: () => void) => controller.subscribe(listener), [controller]);
    const snapshot = useCallback(() => controller.getState(), [controller]);
    const state = useSyncExternalStore(subscribe, snapshot, snapshot);
    useEffect(() => {
        if (active) controller.start();
        return () => controller.stop();
    }, [controller, active]);
    useEffect(() => () => controller.dispose(), [controller]);
    return state;
}

export function listData<Item, Query>(state: ArcPageState<Item, Query>): ArcData<readonly Item[]> {
    if (state.page !== null) return { state: "ready", value: state.page.items };
    if (state.error !== null) {
        return { state: "failed", reason: state.error instanceof Error ? state.error.message : String(state.error) };
    }
    return { state: "unknown" };
}

export function listPagination<Item, Query>(controller: ArcPageController<Item, Query>, state: ArcPageState<Item, Query>, label: string, hideSinglePage = false) {
    return <ArcBoardPagination controller={controller} state={state} label={label} hideSinglePage={hideSinglePage} />;
}

function sameValue(left: unknown, right: unknown): boolean {
    if (Object.is(left, right)) return true;
    if (left === null || right === null || typeof left !== "object" || typeof right !== "object") return false;
    if (Array.isArray(left) !== Array.isArray(right)) return false;
    const leftKeys = Object.keys(left);
    const rightKeys = Object.keys(right);
    if (leftKeys.length !== rightKeys.length) return false;
    const a = left as Record<string, unknown>;
    const b = right as Record<string, unknown>;
    return leftKeys.every((key) => Object.hasOwn(b, key) && sameValue(a[key], b[key]));
}

export function sameArcPage<Item>(left: ArcPage<Item>, right: ArcPage<Item>): boolean {
    return sameValue(left, right);
}

export function sameArcError(left: unknown, right: unknown): boolean {
    return left instanceof Error && right instanceof Error && left.name === right.name && left.message === right.message;
}

export function arcGroupKey(key: string | number | null): string {
    return `${typeof key}:${String(key)}`;
}

export function arcGroupLabel(key: string | number | null): string {
    if (key === null) return "No project";
    const label = String(key).replaceAll("_", " ");
    return label.slice(0, 1).toUpperCase() + label.slice(1);
}
