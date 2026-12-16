import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type DragEvent, type ReactNode } from "react";

import type { ContentAreaId, LocationId } from "../layout/model.ts";
import { GENERIC_PAGE_KIND } from "../pagepane/kinds.ts";
import { CORE_CONTAINERS, CORE_VIEWS } from "../registry/core.ts";

export type DragPayload =
    | { readonly kind: "view"; readonly id: string }
    | { readonly kind: "container"; readonly id: string }
    | { readonly kind: "item"; readonly type: string; readonly id: string };

// The container a drag stands for, when it stands for one.
export function draggedContainer(payload: DragPayload): string | undefined {
    if (payload.kind === "container") return payload.id;
    return undefined;
}

export function canDropInLocation(payload: DragPayload, location: LocationId): boolean {
    if (payload.kind === "item") return false;
    if (draggedContainer(payload) === CORE_CONTAINERS.chat || (payload.kind === "view" && payload.id === CORE_VIEWS.chat)) {
        return location === "rightPane";
    }
    return payload.id !== GENERIC_PAGE_KIND;
}

interface DragApi {
    readonly payload: DragPayload | undefined;
    readonly sourceArea: ContentAreaId | undefined;
    // The id of the drop target the pointer is over, so only the innermost one lights up.
    readonly hover: string | undefined;
    readonly setHover: (id: string | undefined) => void;
    readonly start: (payload: DragPayload, event: DragEvent) => void;
    readonly end: (expected?: DragPayload) => void;
    readonly startFrameItem: (source: HTMLIFrameElement, item: FrameDragItem, verify: () => Promise<boolean>) => void;
    readonly endFrameItem: (source: HTMLIFrameElement, nonce?: string) => boolean;
    readonly validateDrop: (payload: DragPayload, transfer: DataTransfer) => boolean | Promise<boolean>;
}

export interface FrameDragItem {
    readonly type: string;
    readonly id: string;
    readonly nonce: string;
}

function areaOf(source: Element): "center" | "rightPane" | undefined {
    const placement = source.closest("[data-placement], [data-content-area]");
    const area = placement?.getAttribute("data-placement") ?? placement?.getAttribute("data-content-area");
    return area === "center" || area === "rightPane" ? area : undefined;
}

export function frameDragItem(value: unknown): FrameDragItem | undefined {
    if (typeof value !== "object" || value === null || Array.isArray(value)) return undefined;
    const item = value as Record<string, unknown>;
    if (typeof item.type !== "string" || item.type.length === 0 || item.type.length > 200
        || typeof item.id !== "string" || item.id.length === 0 || item.id.length > 2048
        || typeof item.nonce !== "string" || !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(item.nonce)) return undefined;
    return { type: item.type, id: item.id, nonce: item.nonce };
}

export function nextFrameDragSequence(value: unknown, previous: number): number | undefined {
    return typeof value === "number" && Number.isSafeInteger(value) && value > previous ? value : undefined;
}

const DragContext = createContext<DragApi | undefined>(undefined);

const MIME = "application/x-vera-layout";

export function DragProvider({ children }: { readonly children: ReactNode }) {
    const [payload, setPayload] = useState<DragPayload | undefined>(undefined);
    const [hover, setHover] = useState<string | undefined>(undefined);
    const [sourceArea, setSourceArea] = useState<ContentAreaId | undefined>(undefined);
    const current = useRef<{ payload: DragPayload; source: Element; timer?: ReturnType<typeof setTimeout>; observer: MutationObserver; frame?: { item: FrameDragItem; verify: () => Promise<boolean>; dropping: boolean } } | undefined>(undefined);

    const end = useCallback((expected?: DragPayload): void => {
        const drag = current.current;
        if (expected !== undefined && drag?.payload !== expected) return;
        current.current = undefined;
        if (drag) {
            clearTimeout(drag.timer);
            drag.observer.disconnect();
        }
        setPayload(undefined);
        setSourceArea(undefined);
        setHover(undefined);
    }, []);

    const start = useCallback((next: DragPayload, event: DragEvent): void => {
        end();
        event.dataTransfer.setData(MIME, JSON.stringify(next));
        if (next.kind === "view" || next.kind === "container") event.dataTransfer.setData("text/plain", next.id);
        else event.dataTransfer.clearData("text/plain");
        event.dataTransfer.effectAllowed = "move";
        const source = event.currentTarget;
        const area = areaOf(source);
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
                else {
                    setSourceArea(area);
                    setPayload(next);
                }
            }
        }, 0);
    }, [end]);

    const startFrameItem = useCallback((source: HTMLIFrameElement, item: FrameDragItem, verify: () => Promise<boolean>): void => {
        end();
        const next: DragPayload = { kind: "item", type: item.type, id: item.id };
        const observer = new MutationObserver(() => {
            if (current.current?.source === source && !source.isConnected) end();
        });
        const drag = { payload: next, source, observer, frame: { item, verify, dropping: false } };
        current.current = drag;
        observer.observe(source.ownerDocument, { childList: true, subtree: true });
        // The page takes its own drops, so its area gets no drop layer.
        setSourceArea(areaOf(source));
        setPayload(next);
    }, [end]);

    const endFrameItem = useCallback((source: HTMLIFrameElement, nonce?: string): boolean => {
        const drag = current.current;
        if (drag?.source !== source || drag.frame === undefined || (nonce !== undefined && drag.frame.item.nonce !== nonce)) return false;
        if (nonce !== undefined && drag.frame.dropping) return true;
        end(drag.payload);
        return false;
    }, [end]);

    const validateDrop = useCallback((expected: DragPayload, transfer: DataTransfer): boolean | Promise<boolean> => {
        const drag = current.current;
        if (drag === undefined || drag.payload !== expected) return false;
        if (drag.frame === undefined) return true;
        let item: FrameDragItem | undefined;
        try {
            const raw = transfer.getData("application/x-vera-item");
            if (raw.length > 16_384) return false;
            item = frameDragItem(JSON.parse(raw));
        } catch { return false; }
        if (item === undefined || item.type !== drag.frame.item.type || item.id !== drag.frame.item.id || item.nonce !== drag.frame.item.nonce) return false;
        drag.frame.dropping = true;
        return drag.frame.verify().then((verified) => verified && current.current === drag && drag.source.isConnected, () => false);
    }, []);

    useEffect(() => {
        const finish = (event: Event): void => {
            const drag = current.current;
            if (!drag || (event.type === "dragend" && event.target !== drag.source)) return;
            setTimeout(() => { if (current.current === drag && !drag.frame?.dropping) end(drag.payload); }, 0);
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

    const api = useMemo<DragApi>(() => ({ payload, sourceArea, hover, setHover, start, end, startFrameItem, endFrameItem, validateDrop }), [payload, sourceArea, hover, start, end, startFrameItem, endFrameItem, validateDrop]);
    return <DragContext.Provider value={api}>{children}</DragContext.Provider>;
}

export function useOptionalDrag(): DragApi | undefined {
    return useContext(DragContext);
}

export function useDrag(): DragApi {
    const api = useOptionalDrag();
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

const NO_DROP: DropTarget = { active: false, over: false, props: {} };

// Without a DragProvider nothing can be dragged, so the target stays inert.
export function useDropTarget({ id, accepts, onDrop, onOver }: DropOptions): DropTarget {
    const drag = useOptionalDrag();
    if (drag === undefined) return NO_DROP;
    const { payload, hover, setHover, end, validateDrop } = drag;
    const active = payload !== undefined && accepts(payload);
    if (!active) return { active: false, over: false, props: {} };
    return {
        active,
        over: hover === id,
        props: {
            onDragOver: (event) => {
                if (event.defaultPrevented && event.dataTransfer.types.includes("application/x-vera-task")) return;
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
                if (event.defaultPrevented && event.dataTransfer.types.includes("application/x-vera-task")) return;
                if (!accepts(payload)) {
                    if (hover === id) setHover(undefined);
                    return;
                }
                event.preventDefault();
                event.stopPropagation();
                const valid = validateDrop(payload, event.dataTransfer);
                if (typeof valid === "boolean") {
                    if (valid) onDrop(payload, event);
                    end(payload);
                } else {
                    const savedEvent = { ...event, currentTarget: event.currentTarget } as DragEvent;
                    void valid.then((accepted) => {
                        if (accepted) onDrop(payload, savedEvent);
                    }).finally(() => end(payload));
                }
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
