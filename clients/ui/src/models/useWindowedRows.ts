import { useCallback, useLayoutEffect, useRef, useState, type RefObject, type UIEvent } from "react";

const OVERSCAN = 3;
const FALLBACK_VIEWPORT = 400;

interface ScrollMetrics {
    readonly ref: (node: HTMLDivElement | null) => void;
    readonly elementRef: RefObject<HTMLDivElement | null>;
    readonly onScroll: (event: UIEvent<HTMLDivElement>) => void;
    // Reads the element again after the caller moves its scroll position.
    readonly sync: () => void;
    readonly space: number;
    readonly rowHeight: number;
    readonly scrollTop: number;
    readonly viewportHeight: number;
}

// A row is 14 space units; the lists' CSS uses the same number.
const ROW_UNITS = 14;

function useScrollMetrics(fallbackRowHeight: number): ScrollMetrics {
    const elementRef = useRef<HTMLDivElement>(null);
    const [element, setElement] = useState<HTMLDivElement | null>(null);
    const ref = useCallback((node: HTMLDivElement | null) => {
        elementRef.current = node;
        setElement(node);
    }, []);
    const [viewport, setViewport] = useState({ top: 0, height: FALLBACK_VIEWPORT });
    const [space, setSpace] = useState(fallbackRowHeight / ROW_UNITS);
    const setMeasuredViewport = useCallback((node: HTMLDivElement): void => {
        const next = { top: node.scrollTop, height: node.clientHeight || FALLBACK_VIEWPORT };
        setViewport((current) => (current.top === next.top && current.height === next.height ? current : next));
    }, []);
    useLayoutEffect(() => {
        if (element === null) return;
        const update = () => {
            const unit = Number.parseFloat(element.ownerDocument.defaultView?.getComputedStyle(element).getPropertyValue("--vera-space") ?? "");
            if (Number.isFinite(unit) && unit > 0) setSpace(unit);
            setMeasuredViewport(element);
        };
        update();
        if (typeof ResizeObserver === "undefined") return;
        const observer = new ResizeObserver(update);
        observer.observe(element);
        return () => observer.disconnect();
    }, [element, setMeasuredViewport]);
    const onScroll = useCallback((event: UIEvent<HTMLDivElement>) => {
        const next = { top: event.currentTarget.scrollTop, height: event.currentTarget.clientHeight || FALLBACK_VIEWPORT };
        setViewport((current) => (current.top === next.top && current.height === next.height ? current : next));
    }, []);
    const sync = useCallback(() => {
        const node = elementRef.current;
        if (node !== null) setMeasuredViewport(node);
    }, [setMeasuredViewport]);
    return { ref, elementRef, onScroll, sync, space, rowHeight: space * ROW_UNITS, scrollTop: viewport.top, viewportHeight: viewport.height };
}

function revealInto(element: HTMLDivElement, top: number, height: number): void {
    const viewport = element.clientHeight || FALLBACK_VIEWPORT;
    if (top < element.scrollTop) element.scrollTop = top;
    else if (top + height > element.scrollTop + viewport) element.scrollTop = top + height - viewport;
}

export function useWindowedRows(count: number, fallbackRowHeight: number) {
    const metrics = useScrollMetrics(fallbackRowHeight);
    const rowHeight = metrics.rowHeight;
    const start = Math.max(0, Math.min(count, Math.floor(metrics.scrollTop / rowHeight) - OVERSCAN));
    const end = Math.min(count, Math.ceil((metrics.scrollTop + metrics.viewportHeight) / rowHeight) + OVERSCAN);
    const { elementRef, sync } = metrics;
    const reveal = useCallback((index: number) => {
        if (elementRef.current === null || index < 0) return;
        revealInto(elementRef.current, index * rowHeight, rowHeight);
        sync();
    }, [elementRef, rowHeight, sync]);
    return { ref: metrics.ref, onScroll: metrics.onScroll, reveal, start, end, top: start * rowHeight, bottom: (count - end) * rowHeight };
}

// A scroller that holds the list further down its content, such as a menu with headings above the list.
export interface WindowedViewport {
    readonly top: number;
    readonly height: number;
    // The list's offset from the top of the scrollable content.
    readonly offset: number;
    readonly scroller?: RefObject<HTMLDivElement | null>;
}

// Items whose heights are given in space units, for lists that interleave shorter headings with rows.
export function useWindowedSpans(spans: readonly number[], fallbackRowHeight: number, viewport?: WindowedViewport) {
    const metrics = useScrollMetrics(fallbackRowHeight);
    const offsets: number[] = [0];
    for (const span of spans) offsets.push(offsets[offsets.length - 1]! + span * metrics.space);
    const count = spans.length;
    const total = offsets[count] ?? 0;
    const scrollTop = viewport === undefined ? metrics.scrollTop : Math.max(0, viewport.top - viewport.offset);
    const viewportHeight = viewport?.height ?? metrics.viewportHeight;
    const start = Math.max(0, Math.min(count, firstItemAfter(offsets, scrollTop) - OVERSCAN));
    const end = Math.min(count, firstItemAfter(offsets, scrollTop + viewportHeight) + OVERSCAN);
    const { elementRef, sync } = metrics;
    const scroller = viewport?.scroller;
    const offset = viewport?.offset;
    const reveal = useCallback((index: number) => {
        if (index < 0 || index >= count) return;
        const top = offsets[index] ?? 0;
        const height = (offsets[index + 1] ?? top) - top;
        const target = scroller?.current;
        if (target !== undefined && target !== null && offset !== undefined) {
            revealInto(target, offset + top, height);
            return;
        }
        if (elementRef.current === null) return;
        revealInto(elementRef.current, top, height);
        sync();
    }, [count, elementRef, offsets, offset, scroller, sync]);
    return { ref: metrics.ref, onScroll: metrics.onScroll, reveal, start, end, top: offsets[start] ?? 0, bottom: total - (offsets[end] ?? total) };
}

function firstItemAfter(offsets: readonly number[], y: number): number {
    const count = offsets.length - 1;
    let index = 0;
    while (index < count && (offsets[index + 1] ?? 0) <= y) index += 1;
    return index;
}
