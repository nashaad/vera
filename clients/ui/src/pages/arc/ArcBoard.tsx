import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from "react";

import { TaskResultFooter } from "./TaskResultFooter.tsx";
import { ChevronRightIcon, PlusIcon } from "../../components/Icons.tsx";
import { StatusMark } from "./DesktopTaskTable.tsx";
import type { ArcGroupBy } from "./types.ts";
import { ARC_BOARD_MAX_GROUPS } from "../../state/frameBudget.ts";
import type { ArcBoardController, ArcBoardColumn } from "./board-controller.ts";
import type { ArcPageController, ArcPageState } from "./page-controller.ts";
import { useArcDesktop } from "./ArcDesktop.tsx";

export interface ArcBoardBinding<Key, Item, Filter, Query> {
    controller: ArcBoardController<Key, Item, Filter, Query>;
    groupKey: (key: Key) => string;
    groupLabel: (key: Key) => string;
}

export interface ArcBoardProps<Key, Item, Filter, Query> extends ArcBoardBinding<Key, Item, Filter, Query> {
    empty?: ReactNode;
    total?: number;
    taskGrouping?: ArcGroupBy;
    addToGroup?: (key: Key, label: string) => void;
    dropInGroup?: (key: Key, id: string) => void;
    itemKey: (item: Item) => string;
    renderCard: (item: Item) => ReactNode;
    hideSinglePage?: boolean;
}

interface Anchor<Key> {
    key: Key;
    offset: number;
}

export function visibleColumns<Key>(
    columns: readonly { key: Key; left: number; right: number }[],
    left: number,
    right: number,
): { keys: Key[]; anchor: Anchor<Key> | null } {
    const visible = columns.filter((column) => column.right > left && column.left < right);
    return {
        keys: visible.map((column) => column.key),
        anchor: visible.length ? { key: visible[0]!.key, offset: visible[0]!.left - left } : null,
    };
}

export function anchorDelta<Key>(
    anchor: Anchor<Key> | null,
    columns: readonly { key: Key; left: number }[],
    viewportLeft: number,
): number {
    if (anchor === null) return 0;
    const column = columns.find((candidate) => Object.is(candidate.key, anchor.key));
    return column ? column.left - viewportLeft - anchor.offset : 0;
}

export interface ArcColumnObserver<ElementType> {
    observe: (element: ElementType) => void;
    unobserve: (element: ElementType) => void;
}

export function reconcileObservedColumns<ElementType>(
    observer: ArcColumnObserver<ElementType> | null,
    observed: Set<ElementType>,
    intersecting: Set<ElementType>,
    next: ReadonlySet<ElementType>,
): void {
    for (const element of observed) {
        if (!next.has(element)) {
            observer?.unobserve(element);
            observed.delete(element);
            intersecting.delete(element);
        }
    }
    for (const element of next) {
        if (!observed.has(element)) {
            observed.add(element);
            observer?.observe(element);
        }
    }
}

export interface ArcIntersectionEntry<ElementType> {
    target: ElementType;
    isIntersecting: boolean;
}

export function recordBoardIntersections<ElementType>(
    entries: readonly ArcIntersectionEntry<ElementType>[],
    observed: ReadonlySet<ElementType>,
    intersecting: Set<ElementType>,
): void {
    for (const entry of entries) {
        if (!observed.has(entry.target)) continue;
        if (entry.isIntersecting) intersecting.add(entry.target);
        else intersecting.delete(entry.target);
    }
}

function errorText(error: unknown): string {
    return error instanceof Error ? error.message : typeof error === "string" ? error : "Please try again.";
}

const focusableSelector = 'button:not(:disabled), a[href], input:not(:disabled), select:not(:disabled), textarea:not(:disabled), [tabindex]:not([tabindex="-1"])';

interface ArcBoardPaginationProps<Item, Query> {
    controller: ArcPageController<Item, Query>;
    label: string;
    state: ArcPageState<Item, Query>;
    hideSinglePage?: boolean;
}

export function ArcBoardPagination<Item, Query>({ controller, label, state, hideSinglePage }: ArcBoardPaginationProps<Item, Query>) {
    const desktop = useArcDesktop();
    const group = useRef<HTMLDivElement>(null);
    const pending = useRef<{ direction: "back" | "next"; parent: HTMLElement; moved: boolean; stop: () => void } | null>(null);
    useLayoutEffect(() => {
        const request = pending.current;
        if (!request || state.loading) return;
        request.stop();
        pending.current = null;
        if (request.moved) return;
        const button = group.current?.querySelector<HTMLButtonElement>(`[data-page-direction="${request.direction}"]`);
        if (button && !button.disabled) {
            button.focus();
            return;
        }
        const otherDirection = request.direction === "back" ? "next" : "back";
        const otherButton = group.current?.querySelector<HTMLButtonElement>(`[data-page-direction="${otherDirection}"]`);
        const heading = request.parent.closest(".arc-page")?.querySelector<HTMLElement>("h1");
        const fallback = desktop
            ? request.parent.querySelector<HTMLElement>("[data-arc-pagination-target]") ?? request.parent.closest<HTMLElement>(".arc-page")
            : (otherButton && !otherButton.disabled ? otherButton : heading);
        if (fallback?.isConnected) {
            if ((desktop || fallback === heading) && !fallback.hasAttribute("tabindex")) fallback.tabIndex = -1;
            fallback.focus();
        }
    }, [desktop, state.loading, state.page, state.error, state.backCount]);
    useEffect(() => () => pending.current?.stop(), []);

    const turn = (button: HTMLButtonElement, direction: "back" | "next") => {
        pending.current?.stop();
        pending.current = null;
        const doc = button.ownerDocument;
        const parent = group.current?.parentElement;
        if (doc.activeElement === button && parent) {
            const request = { direction, parent, moved: false, stop: () => doc.removeEventListener("focusin", onFocus) };
            const onFocus = (event: FocusEvent) => {
                if (event.target !== button && event.target !== doc.body) request.moved = true;
            };
            pending.current = request;
            doc.addEventListener("focusin", onFocus);
        }
        if (direction === "back") controller.previous();
        else controller.next();
    };

    if (hideSinglePage && state.page !== null && state.backCount === 0 && state.page.nextCursor === null) return null;
    return <div ref={group} className="arc-board-pagination" role="group" aria-label={`${label} pages`}>
        <button
            className="ghost-btn"
            type="button"
            data-page-direction="back"
            disabled={state.loading || state.backCount === 0}
            onClick={(event) => turn(event.currentTarget, "back")}
        >
            Back
        </button>
        <button
            className="ghost-btn"
            type="button"
            data-page-direction="next"
            disabled={state.loading || state.page?.nextCursor == null}
            onClick={(event) => turn(event.currentTarget, "next")}
        >
            Next
        </button>
    </div>;
}

const defaultStatusLanes = new Set(["draft", "needs_breakdown", "done", "failed"]);

function ColumnPage<Item, Query>({
    controller,
    label,
    itemKey,
    renderCard,
    hideSinglePage,
    taskBoard,
    enterFrom,
    entryDirection,
    finishEntry,
}: {
    controller: ArcPageController<Item, Query>;
    label: string;
    itemKey: (item: Item) => string;
    renderCard: (item: Item) => ReactNode;
    hideSinglePage?: boolean;
    taskBoard?: boolean;
    enterFrom?: HTMLElement;
    entryDirection?: "forward" | "backward";
    finishEntry: () => void;
}) {
    const subscribe = useCallback((notify: () => void) => controller.subscribe(notify), [controller]);
    const getSnapshot = useCallback(() => controller.getState(), [controller]);
    const state = useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
    const cards = useRef<HTMLDivElement>(null);
    useLayoutEffect(() => {
        if (!enterFrom || state.loading || (!state.page && !state.error)) return;
        const doc = enterFrom.ownerDocument;
        if (doc.activeElement === enterFrom) {
            if (entryDirection === "backward") {
                const group = enterFrom.closest(".arc-group");
                const controls = Array.from(group?.querySelectorAll<HTMLElement>(focusableSelector) ?? [])
                    .filter((element) => element !== enterFrom && !element.closest("[hidden]"));
                controls[controls.length - 1]?.focus();
            } else {
                const first = cards.current?.querySelector<HTMLElement>(focusableSelector);
                const focusable = first ? [] : Array.from(doc.querySelectorAll<HTMLElement>(focusableSelector)).filter((element) => !element.closest("[hidden]"));
                (first ?? focusable[focusable.indexOf(enterFrom) + 1])?.focus();
            }
        }
        finishEntry();
    }, [enterFrom, entryDirection, finishEntry, state.loading, state.page, state.error]);
    return <>
        {state.loading && <p role="status">Loading items...</p>}
        {state.stale && <p role="status">Items may be out of date.</p>}
        {state.error !== null && <p role="alert">
            Items could not be loaded: {errorText(state.error)}
        </p>}
        {state.page !== null && state.page.items.length === 0 && !state.loading && <p className="arc-board-empty">{taskBoard ? "No tasks" : "No items on this page."}</p>}
        {state.page !== null && <div ref={cards} className="arc-items" tabIndex={-1} data-arc-pagination-target>
            {state.page.items.map((item) => <div key={itemKey(item)}>{renderCard(item)}</div>)}
        </div>}
        <ArcBoardPagination controller={controller} label={label} state={state} hideSinglePage={hideSinglePage} />
    </>;
}

export function ArcBoard<Key, Item, Filter, Query>({
    controller,
    itemKey,
    groupKey,
    groupLabel,
    renderCard, addToGroup, dropInGroup, taskGrouping, empty, total,
    hideSinglePage,
}: ArcBoardProps<Key, Item, Filter, Query>) {
    const subscribe = useCallback((notify: () => void) => controller.subscribe(notify), [controller]);
    const getSnapshot = useCallback(() => controller.getState(), [controller]);
    const state = useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
    const [dragging, setDragging] = useState(false);
    const [dropTarget, setDropTarget] = useState<string | null>(null);
    const finishDrag = () => { setDragging(false); setDropTarget(null); };
    const columns = useMemo(() => {
        if (taskGrouping === "project" || taskGrouping === "epic" || taskGrouping === "assignee") {
            return [...state.columns].sort((a, b) => {
                if (a.key === null || b.key === null) return (taskGrouping === "assignee" ? -1 : 1) * (Number(b.key === null) - Number(a.key === null));
                return (a.label ?? groupLabel(a.key)).localeCompare(b.label ?? groupLabel(b.key));
            });
        }
        if (taskGrouping !== "status") return state.columns;
        const visible = state.columns.filter((column) => column.count > 0 || defaultStatusLanes.has(String(column.key)));
        if (!dragging) return visible;
        const empty = state.columns.filter((column) => column.count === 0 && !defaultStatusLanes.has(String(column.key)));
        return [...visible, ...empty];
    }, [state.columns, taskGrouping, dragging, groupLabel]);
    const [folded, setFolded] = useState<readonly string[]>([]);
    const viewport = useRef<HTMLDivElement>(null);
    const [entry, setEntry] = useState<{ key: Key; heading: HTMLElement; direction: "forward" | "backward" } | null>(null);
    const anchor = useRef<Anchor<Key> | null>(null);
    const previousKeys = useRef<readonly Key[]>([]);
    const previousController = useRef(controller);
    const columnKeys = useRef<readonly Key[]>([]);
    const observerRef = useRef<IntersectionObserver | null>(null);
    const observed = useRef<Set<HTMLElement>>(new Set());
    const intersecting = useRef<Set<HTMLElement>>(new Set());
    const measureRef = useRef<((refreshIntersections?: boolean) => void) | null>(null);
    const focusedColumn = useRef<{ key: Key; element: HTMLElement } | null>(null);

    useEffect(() => {
        controller.start();
        return () => {
            controller.setVisible([], null);
            controller.stop();
        };
    }, [controller]);

    useLayoutEffect(() => {
        const root = viewport.current;
        if (!root) return;
        const measure = (refreshIntersections = false) => {
            const elements = Array.from(root.children) as HTMLElement[];
            const keys = columnKeys.current;
            if (elements.length !== keys.length) return;
            const bounds = root.getBoundingClientRect();
            if (bounds.width === 0 || bounds.height === 0) return;
            if (refreshIntersections && observerRef.current !== null) {
                intersecting.current.clear();
                for (const element of elements) {
                    const rect = element.getBoundingClientRect();
                    if (rect.right > bounds.left && rect.left < bounds.right) intersecting.current.add(element);
                }
            }
            const positions = elements.flatMap((element, index) => {
                if (observerRef.current !== null && !intersecting.current.has(element)) return [];
                const rect = element.getBoundingClientRect();
                return [{ key: keys[index]!, left: rect.left, right: rect.right }];
            });
            const visible = visibleColumns(positions, bounds.left, bounds.right);
            if (visible.anchor !== null) anchor.current = visible.anchor;
            controller.setVisible(visible.keys, visible.anchor);
            const last = elements[elements.length - 1];
            if (visible.keys.length && last && last.getBoundingClientRect().right <= bounds.right + root.clientWidth
                && (!taskGrouping || last.getBoundingClientRect().top <= root.ownerDocument.documentElement.clientHeight * 2)) {
                controller.nearEnd();
            }
        };
        let frame: number | null = null;
        const schedule = () => {
            if (frame !== null) return;
            frame = requestAnimationFrame(() => {
                frame = null;
                measure();
            });
        };
        const observer = typeof IntersectionObserver === "undefined" ? null : new IntersectionObserver((entries) => {
            recordBoardIntersections(entries, observed.current, intersecting.current);
            schedule();
        }, { root });
        observerRef.current = observer;
        measureRef.current = measure;
        root.addEventListener("scroll", schedule, { passive: true });
        if (taskGrouping) root.ownerDocument.addEventListener("scroll", schedule, true);
        const resize = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(schedule);
        resize?.observe(root);
        return () => {
            observer?.disconnect();
            observerRef.current = null;
            observed.current.clear();
            intersecting.current.clear();
            measureRef.current = null;
            resize?.disconnect();
            root.removeEventListener("scroll", schedule);
            if (taskGrouping) root.ownerDocument.removeEventListener("scroll", schedule, true);
            if (frame !== null) cancelAnimationFrame(frame);
        };
    }, [controller, taskGrouping]);

    useLayoutEffect(() => {
        const root = viewport.current;
        if (!root) return;
        if (previousController.current !== controller || state.columns.length === 0) {
            previousController.current = controller;
            anchor.current = null;
            previousKeys.current = [];
            root.scrollLeft = 0;
        }
        const elements = Array.from(root.children) as HTMLElement[];
        const keys = columns.map((column) => column.key);
        const changed = keys.length !== previousKeys.current.length
            || keys.some((key, index) => !Object.is(key, previousKeys.current[index]));
        if (changed && anchor.current !== null) {
            const index = keys.findIndex((key) => Object.is(key, anchor.current!.key));
            if (index >= 0) {
                const position = { key: keys[index]!, left: elements[index]!.getBoundingClientRect().left };
                root.scrollLeft += anchorDelta(anchor.current, [position], root.getBoundingClientRect().left);
            }
        }
        const focused = focusedColumn.current;
        if (focused && !keys.some((key) => Object.is(key, focused.key))) {
            focusedColumn.current = null;
            const active = root.ownerDocument.activeElement;
            if (!focused.element.isConnected && (active === root.ownerDocument.body || active === focused.element)) {
                const oldIndex = previousKeys.current.findIndex((key) => Object.is(key, focused.key));
                const candidates = [...previousKeys.current.slice(oldIndex + 1), ...previousKeys.current.slice(0, oldIndex).reverse()];
                const target = candidates.find((key) => keys.some((candidate) => Object.is(candidate, key)));
                const index = keys.findIndex((key) => Object.is(key, target));
                elements[index]?.querySelector<HTMLElement>(".arc-board-heading")?.focus();
            }
        }
        previousKeys.current = keys;
        columnKeys.current = keys;
        reconcileObservedColumns(observerRef.current, observed.current, intersecting.current, new Set(elements));
        measureRef.current?.();
    }, [controller, columns]);

    const taskCount = state.columns.reduce((sum, column) => sum + column.count, 0);
    if (empty && state.loaded && !state.loading && state.error === null && !taskCount) return <>{empty}<TaskResultFooter count={0} total={total} /></>;
    return <section aria-label="Board">
        {state.loading && <p role="status">Loading groups...</p>}
        {state.stale && <p role="status">Groups may be out of date.</p>}
        {state.error !== null && <p role="alert">
            Groups could not be loaded: {errorText(state.error)}
        </p>}
        {!state.loading && state.error === null && state.columns.length === 0 && <p>
            {state.loaded ? "No groups to show." : "Groups not loaded."}
        </p>}
        {state.columns.length >= ARC_BOARD_MAX_GROUPS && state.nextCursor !== null && <p>
            Only the first {ARC_BOARD_MAX_GROUPS} groups are shown.
        </p>}
        <div className="arc-groups arc-board" data-layout="board" ref={viewport} tabIndex={0} aria-label="Board columns" data-task-board={taskGrouping ? true : undefined}
            onDragStart={(event) => { if (dropInGroup && event.dataTransfer.types.includes("application/x-vera-task")) setDragging(true); }}
            onDragEnd={finishDrag} onDrop={finishDrag}>
            {columns.map((column: ArcBoardColumn<Key, Item, Query>, index) => {
                const key = groupKey(column.key);
                const expanded = !folded.includes(key);
                const label = column.label ?? groupLabel(column.key);
                return <section className="arc-group" key={groupKey(column.key)} aria-label={label} data-drop-target={dropTarget === key || undefined}
                    onDragEnter={(event) => {
                        if (dropInGroup && event.dataTransfer.types.includes("application/x-vera-task")) setDropTarget(key);
                    }}
                    onDragLeave={(event) => {
                        if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setDropTarget((target) => target === key ? null : target);
                    }}
                    onDragOver={(event) => { if (dropInGroup && event.dataTransfer.types.includes("application/x-vera-task")) event.preventDefault(); }}
                    onDrop={(event) => {
                        const id = event.dataTransfer.getData("application/x-vera-task");
                        if (id && dropInGroup) { event.preventDefault(); dropInGroup(column.key, id); }
                    }} onFocusCapture={(event) => {
                    focusedColumn.current = { key: column.key, element: event.target as HTMLElement };
                }} onBlurCapture={(event) => {
                    if (event.relatedTarget && !event.currentTarget.contains(event.relatedTarget as Node)) focusedColumn.current = null;
                }}>
                    <h3 className="arc-board-heading" tabIndex={0} onFocus={(event) => {
                        event.currentTarget.scrollIntoView({ block: "nearest", inline: "nearest" });
                        const root = viewport.current;
                        const group = event.currentTarget.parentElement;
                        if (root && group) {
                            const bounds = root.getBoundingClientRect();
                            const rect = group.getBoundingClientRect();
                            if (bounds.width > 0 && rect.width <= root.clientWidth) {
                                const left = bounds.left + root.clientLeft;
                                const right = left + root.clientWidth;
                                if (rect.left < left) root.scrollLeft += rect.left - left;
                                else if (rect.right > right) root.scrollLeft += rect.right - right;
                            }
                        }
                        measureRef.current?.(true);
                    }} onBlur={() => setEntry(null)} onKeyDown={(event) => {
                        if (event.key !== "Tab") return;
                        if (event.shiftKey) {
                            const previous = columns[index - 1];
                            const page = previous?.controller?.getState();
                            if (!previous || (page && !page.loading && (page.page || page.error))) return;
                            const heading = event.currentTarget.parentElement?.previousElementSibling?.querySelector<HTMLElement>(".arc-board-heading");
                            if (!heading) return;
                            event.preventDefault();
                            heading.focus();
                            setEntry({ key: previous.key, heading, direction: "backward" });
                            return;
                        }
                        const page = column.controller?.getState();
                        const mountedCard = event.currentTarget.parentElement?.querySelector(".arc-items")?.querySelector<HTMLElement>(focusableSelector);
                        if (mountedCard || page?.error || (page?.page && page.page.items.length === 0)) return;
                        event.preventDefault();
                        setEntry({ key: column.key, heading: event.currentTarget, direction: "forward" });
                    }}>{taskGrouping || addToGroup ? <button type="button" className="arc-section-toggle" aria-expanded={expanded}
                        onClick={() => setFolded((keys) => expanded ? [...keys, key] : keys.filter((item) => item !== key))}>
                        {taskGrouping && <ChevronRightIcon />}{taskGrouping === "status" && <span aria-hidden="true"><StatusMark status={String(column.key)} /></span>}
                        <span className="arc-board-label">{label}</span> <small>{column.count}</small></button> : <>{label} <span>{column.count}</span></>}</h3>
                    {addToGroup && <button className={taskGrouping ? "arc-section-add" : "ghost-btn"} type="button" aria-label={"New task in " + label} onClick={() => addToGroup(column.key, label)}>{taskGrouping ? <PlusIcon /> : "+"}</button>}
                    {expanded && column.controller !== null && <ColumnPage
                        controller={column.controller}
                        taskBoard={!!taskGrouping}
                        label={label}
                        itemKey={itemKey}
                        renderCard={renderCard}
                        hideSinglePage={hideSinglePage}
                        enterFrom={entry?.key === column.key ? entry.heading : undefined}
                        entryDirection={entry?.key === column.key ? entry.direction : undefined}
                        finishEntry={() => setEntry(null)}
                    />}
                </section>;
            })}
        </div>
        {taskGrouping && state.loaded && <TaskResultFooter count={taskCount} total={total} paged={!!state.nextCursor} />}
    </section>;
}
