import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type DragEvent, type ReactNode } from "react";

import type { LocationId } from "../layout/model.ts";
import { GENERIC_PAGE_KIND } from "../pagepane/kinds.ts";
import { CORE_CONTAINERS, CORE_VIEWS } from "../registry/core.ts";

export type DragPayload =
    | { readonly kind: "view"; readonly id: string }
    | { readonly kind: "container"; readonly id: string }
    | { readonly kind: "center"; readonly id: string }
    // A tab in the right pane; dropped on another location it moves its container.
    | { readonly kind: "tab"; readonly id: string; readonly container: string };

// The container a drag stands for, when it stands for one.
export function draggedContainer(payload: DragPayload): string | undefined {
    if (payload.kind === "container") return payload.id;
    return payload.kind === "tab" ? payload.container : undefined;
}

export function canDropInLocation(payload: DragPayload, location: LocationId): boolean {
    if (payload.kind === "center") return false;
    if (draggedContainer(payload) === CORE_CONTAINERS.chat || (payload.kind === "view" && payload.id === CORE_VIEWS.chat)) {
        return location === "rightPane";
    }
    if (payload.kind === "tab" && payload.container === GENERIC_PAGE_KIND) return location === "rightPane";
    return payload.id !== GENERIC_PAGE_KIND;
}

interface DragApi {
    readonly payload: DragPayload | undefined;
    // The id of the drop target the pointer is over, so only the innermost one lights up.
    readonly hover: string | undefined;
    readonly setHover: (id: string | undefined) => void;
    readonly start: (payload: DragPayload, event: DragEvent) => void;
    readonly end: (expected?: DragPayload) => void;
}

const DragContext = createContext<DragApi | undefined>(undefined);

const MIME = "application/x-vera-layout";

export function DragProvider({ children }: { readonly children: ReactNode }) {
    const [payload, setPayload] = useState<DragPayload | undefined>(undefined);
    const [hover, setHover] = useState<string | undefined>(undefined);
    const current = useRef<{ payload: DragPayload; source: Element; timer?: ReturnType<typeof setTimeout>; observer: MutationObserver } | undefined>(undefined);

    const end = useCallback((expected?: DragPayload): void => {
        const drag = current.current;
        if (expected !== undefined && drag?.payload !== expected) return;
        current.current = undefined;
        if (drag) {
            clearTimeout(drag.timer);
            drag.observer.disconnect();
        }
        setPayload(undefined);
        setHover(undefined);
    }, []);

    const start = useCallback((next: DragPayload, event: DragEvent): void => {
        end();
        event.dataTransfer.setData(MIME, JSON.stringify(next));
        if (next.kind === "view" || next.kind === "container") event.dataTransfer.setData("text/plain", next.id);
        else event.dataTransfer.clearData("text/plain");
        event.dataTransfer.effectAllowed = "move";
        const source = event.currentTarget;
        const observer = new MutationObserver(() => {
            if (current.current?.source === source && !source.isConnected) end();
        });
        const drag = { payload: next, source, observer, timer: undefined as ReturnType<typeof setTimeout> | undefined };
        current.current = drag;
        observer.observe(source.ownerDocument, { childList: true, subtree: true });
        // Changing the DOM inside dragstart cancels the drag, so publication waits a tick.
        drag.timer = setTimeout(() => {
            if (current.current === drag) {
                if (!source.isConnected) end();
                else setPayload(next);
            }
        }, 0);
    }, [end]);

    useEffect(() => {
        const finish = (event: Event): void => {
            const drag = current.current;
            if (!drag || (event.type === "dragend" && event.target !== drag.source)) return;
            setTimeout(() => { if (current.current === drag) end(drag.payload); }, 0);
        };
        const pointer = (event: MouseEvent): void => {
            if (event.type === "pointerdown" || event.buttons === 0) finish(event);
        };
        const dismiss = (): void => end();
        const keydown = (event: KeyboardEvent): void => { if (event.key === "Escape") end(); };
        const visibility = (): void => { if (document.visibilityState === "hidden") end(); };
        window.addEventListener("dragend", finish, true);
        window.addEventListener("drop", finish, true);
        window.addEventListener("pagehide", dismiss);
        window.addEventListener("keydown", keydown, true);
        document.addEventListener("pointerdown", pointer, true);
        document.addEventListener("pointermove", pointer, true);
        document.addEventListener("mousemove", pointer, true);
        document.addEventListener("visibilitychange", visibility);
        return () => {
            window.removeEventListener("dragend", finish, true);
            window.removeEventListener("drop", finish, true);
            window.removeEventListener("pagehide", dismiss);
            window.removeEventListener("keydown", keydown, true);
            document.removeEventListener("pointerdown", pointer, true);
            document.removeEventListener("pointermove", pointer, true);
            document.removeEventListener("mousemove", pointer, true);
            document.removeEventListener("visibilitychange", visibility);
            const drag = current.current;
            current.current = undefined;
            if (drag) {
                clearTimeout(drag.timer);
                drag.observer.disconnect();
            }
        };
    }, [end]);

    const api = useMemo<DragApi>(() => ({ payload, hover, setHover, start, end }), [payload, hover, start, end]);
    return <DragContext.Provider value={api}>{children}</DragContext.Provider>;
}

export function useDrag(): DragApi {
    const api = useContext(DragContext);
    if (api === undefined) throw new Error("useDrag needs a DragProvider.");
    return api;
}

export interface DropTarget {
    // A drag this target accepts is in progress.
    readonly active: boolean;
    // The pointer is over this target and no inner target.
    readonly over: boolean;
    readonly props: {
        readonly onDragOver?: (event: DragEvent) => void;
        readonly onDragLeave?: (event: DragEvent) => void;
        readonly onDrop?: (event: DragEvent) => void;
    };
}

export interface DropOptions {
    readonly id: string;
    readonly accepts: (payload: DragPayload) => boolean;
    readonly onDrop: (payload: DragPayload, event: DragEvent) => void;
    // Called on every dragover, for targets that track where inside them the pointer is.
    readonly onOver?: (event: DragEvent) => void;
}

export function useDropTarget({ id, accepts, onDrop, onOver }: DropOptions): DropTarget {
    const { payload, hover, setHover, end } = useDrag();
    const active = payload !== undefined && accepts(payload);
    if (!active) return { active: false, over: false, props: {} };
    return {
        active,
        over: hover === id,
        props: {
            onDragOver: (event) => {
                if (!accepts(payload)) {
                    if (hover === id) setHover(undefined);
                    return;
                }
                event.preventDefault();
                event.stopPropagation();
                event.dataTransfer.dropEffect = "move";
                setHover(id);
                onOver?.(event);
            },
            onDragLeave: (event) => {
                const next = event.relatedTarget;
                if (next instanceof Node && event.currentTarget.contains(next)) return;
                if (hover === id) setHover(undefined);
            },
            onDrop: (event) => {
                if (!accepts(payload)) {
                    if (hover === id) setHover(undefined);
                    return;
                }
                event.preventDefault();
                event.stopPropagation();
                onDrop(payload, event);
                end(payload);
            },
        },
    };
}

// How many of the entries lie before the pointer along the axis: the index a drop would take
// among them. Pass only the entries still in place, never the one being dragged.
export function dropIndex(
    rects: readonly { readonly start: number; readonly size: number }[],
    pointer: number,
): number {
    let index = 0;
    for (const rect of rects) {
        if (pointer > rect.start + rect.size / 2) index += 1;
    }
    return index;
}
