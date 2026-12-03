import { createContext, useContext, useEffect, useRef } from "react";

import type { MenuEntry } from "../commands/menus.ts";

export interface ViewMenuPosition {
    readonly x: number;
    readonly y: number;
}

export type ViewMenuOpener = (at: ViewMenuPosition) => void;

export interface ViewMenuApi {
    readonly active: boolean;
    readonly headerDraggable: boolean;
    readonly entries: readonly MenuEntry[];
    readonly run: (command: string, args?: unknown) => void;
    readonly register: (open: ViewMenuOpener) => () => void;
}

export const ViewMenuContext = createContext<ViewMenuApi | undefined>(undefined);

export function useViewMenu(): ViewMenuApi | undefined {
    return useContext(ViewMenuContext);
}

export function useOwnViewMenu(open: ViewMenuOpener): ViewMenuApi | undefined {
    const api = useViewMenu();
    const current = useRef(open);
    current.current = open;
    const register = api?.register;
    useEffect(() => register?.((at) => current.current(at)), [register]);
    return api;
}
