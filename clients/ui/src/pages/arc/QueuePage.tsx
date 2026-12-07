import { useCallback, useContext, useEffect, useMemo, useRef, useState, type DragEvent } from "react";

import type { QueueDirection, QueueListOptions, QueuePlacement } from "../../../../../packages/arc/src/types.ts";
import { PlusIcon } from "../../components/Icons.tsx";
import { ArcRecordSheet } from "./ArcRecordSheet.tsx";
import { ArcNewTaskForm } from "./NewTaskForm.tsx";
import { ArcProjectPicker, type ArcProjectPickerChoice } from "./ProjectPicker.tsx";
import { TaskViewNavigation } from "./TaskViewNavigation.tsx";
import { ArcSourceError, type ArcSource } from "./arc-source.ts";
import { listPagination, sameArcError, sameArcPage, useArcList, useArcPageVisibility } from "./live-controls.tsx";
import { ArcPageController, type ArcPageVisibility } from "./page-controller.ts";
import { ArcCreatedTaskContext } from "./create-focus.ts";
import { refreshArcForCreate } from "./create-request.ts";
import { notifyQueueChanged, QUEUE_CHANGED } from "./queue-events.ts";
import { openCreatedArcTask } from "./TasksPage.tsx";
import type { ArcTaskRow } from "./types.ts";

const QUEUE_DRAG_TYPE = "application/x-vera-arc-queue";

interface QueuePageProps {
    source: ArcSource;
    onOpenTask: (id: string) => void;
}

interface QueueRowDrop {
    id: string;
    placement: QueuePlacement;
}

export function QueuePage(props: QueuePageProps) {
    const visibility = useArcPageVisibility();
    if (!visibility) return <div className="arc-empty" role="status">Queue not loaded.</div>;
    return <VisibleQueue {...props} visibility={visibility} />;
}

function GripIcon() {
    return <svg width="10" height="16" viewBox="0 0 10 16" aria-hidden="true" focusable="false">
        {[3, 8, 13].map((y) => [2, 8].map((x) => <circle key={`${x}-${y}`} cx={x} cy={y} r="1.4" fill="currentColor" />))}
    </svg>;
}

function VisibleQueue({ source, onOpenTask, visibility }: QueuePageProps & { visibility: ArcPageVisibility }) {
    const [project, setProject] = useState<ArcProjectPickerChoice | null>(null);
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState("");
    const [dragging, setDragging] = useState<string | null>(null);
    const [hover, setHover] = useState<QueueRowDrop | null>(null);
    const dragSession = useRef<{ id: string; frame: number } | null>(null);
    const [creating, setCreating] = useState(false);
    const newTaskButton = useRef<HTMLButtonElement>(null);
    const restoreNewTask = useRef(false);
    const openCreatedTask = useContext(ArcCreatedTaskContext);
    useEffect(() => {
        if (!creating && restoreNewTask.current) {
            restoreNewTask.current = false;
            newTaskButton.current?.focus();
        }
    }, [creating]);
    const projects = useMemo(() => ({
        listProjects: (options: Parameters<ArcSource["taskCreate"]["listProjects"]>[0]) =>
            source.taskCreate.listProjects({ ...options, includeArchived: true }),
    }), [source]);
    const controller = useMemo(() => new ArcPageController<ArcTaskRow, QueueListOptions>({
        query: {}, limit: 25, visibility, samePage: sameArcPage, sameError: sameArcError,
        fetch: (request) => source.loadQueue(request),
    }), [source, visibility]);
    const state = useArcList(controller, true);
    useEffect(() => {
        const refresh = () => controller.refreshNow();
        document.addEventListener(QUEUE_CHANGED, refresh);
        document.addEventListener("arc-record-closed", refresh);
        return () => {
            document.removeEventListener(QUEUE_CHANGED, refresh);
            document.removeEventListener("arc-record-closed", refresh);
        };
    }, [controller]);
    const changeProject = (choice: ArcProjectPickerChoice | null) => {
        setProject(choice);
        setError("");
        controller.setQuery(choice === null ? {} : { project: choice.key });
    };
    const changeQueue = async (ref: string, direction: QueueDirection | "remove") => {
        if (busy) return;
        setBusy(true);
        setError("");
        try {
            if (direction === "remove") await source.dequeueTask(ref);
            else await source.moveQueuedTask(ref, direction, project?.key);
            notifyQueueChanged(direction === "remove" ? ref : undefined);
        } catch (cause) {
            if (cause instanceof ArcSourceError && cause.outcomeUnknown) notifyQueueChanged(direction === "remove" ? ref : undefined);
            setError(cause instanceof Error ? cause.message : "Could not update the queue.");
        } finally {
            setBusy(false);
        }
    };
    const rows = state.page?.items ?? [];
    const locked = busy || state.loading;
    const changesOrder = (id: string, targetId: string, placement: QueuePlacement): boolean => {
        const from = rows.findIndex((row) => row.id === id);
        const target = rows.findIndex((row) => row.id === targetId);
        if (from < 0 || target < 0 || id === targetId) return false;
        return placement === "before" ? target !== from + 1 : target !== from - 1;
    };
    const placementAt = (event: DragEvent<HTMLElement>): QueuePlacement => {
        const rect = event.currentTarget.getBoundingClientRect();
        return event.clientY < rect.top + rect.height / 2 ? "before" : "after";
    };
    const reorder = async (id: string, targetId: string, placement: QueuePlacement) => {
        if (busy || !changesOrder(id, targetId, placement)) return;
        setBusy(true);
        setError("");
        try {
            await source.moveQueuedTaskTo(id, targetId, placement, project?.key);
            notifyQueueChanged();
        } catch (cause) {
            if (cause instanceof ArcSourceError && cause.outcomeUnknown) notifyQueueChanged();
            setError(cause instanceof Error ? cause.message : "Could not update the queue.");
        } finally {
            setBusy(false);
        }
    };
    const finishDrag = useCallback(function finishDrag() {
        const session = dragSession.current;
        if (session) {
            cancelAnimationFrame(session.frame);
            dragSession.current = null;
            window.removeEventListener("dragend", finishDrag);
            window.removeEventListener("drop", finishDrag);
            setDragging(null);
        }
        setHover(null);
    }, []);
    useEffect(() => () => finishDrag(), [finishDrag]);
    useEffect(() => {
        const id = dragSession.current?.id;
        if (id !== undefined && !rows.some((row) => row.id === id)) finishDrag();
    }, [rows, finishDrag]);
    const startDrag = (event: DragEvent<HTMLButtonElement>, row: ArcTaskRow) => {
        if (locked) {
            event.preventDefault();
            return;
        }
        if (dragSession.current) finishDrag();
        const rowElement = event.currentTarget.closest<HTMLElement>(".arc-queue-row");
        if (rowElement && typeof event.dataTransfer.setDragImage === "function") {
            const rect = rowElement.getBoundingClientRect();
            event.dataTransfer.setDragImage(rowElement, Math.max(0, event.clientX - rect.left), Math.max(0, event.clientY - rect.top));
        }
        event.dataTransfer.setData(QUEUE_DRAG_TYPE, row.id);
        event.dataTransfer.effectAllowed = "move";
        const frame = requestAnimationFrame(() => {
            if (dragSession.current?.id === row.id) setDragging(row.id);
        });
        dragSession.current = { id: row.id, frame };
        window.addEventListener("dragend", finishDrag);
        window.addEventListener("drop", finishDrag);
    };
    return <div className="arc-page-scroll"><main className="arc-page arc-workspace arc-task-workspace">
        <header className="arc-heading">
            <div><h1>Tasks</h1></div>
            <div className="actions">
                <button ref={newTaskButton} className="solid-btn" type="button" disabled={creating} onClick={() => setCreating(true)}>
                    <PlusIcon />New task
                </button>
            </div>
        </header>
        {creating ? <ArcRecordSheet title="New task" close={() => {
            if (!document.querySelector('.arc-create-form button[type="submit"]:disabled')) setCreating(false);
        }}>
            <ArcNewTaskForm
                source={source.taskCreate}
                onCreated={(id, focusDestination) => openCreatedArcTask(id, () => setCreating(false), (taskId) => {
                    if (openCreatedTask) openCreatedTask(taskId, focusDestination);
                    else onOpenTask(taskId);
                })}
                onRefresh={(signal) => refreshArcForCreate(controller, () => "Queue refreshed. A new task is not queued, so look for it in All tasks before creating it again.", signal)}
                onCancel={() => {
                    restoreNewTask.current = true;
                    setCreating(false);
                }}
            />
        </ArcRecordSheet> : null}
        <div className="arc-work-toolbar"><TaskViewNavigation /></div>
        <section className="arc-queue-content">
        <div className="arc-toolbar">
            <h2>Queue</h2>
            <ArcProjectPicker source={projects} value={project} onChange={changeProject} filter all={project === null}
                onAll={() => changeProject(null)} onlyProjects disabled={busy} />
        </div>
        {error ? <p role="alert">{error}</p> : null}
        {state.error ? <p role="alert">{state.error instanceof Error ? state.error.message : "Queue is unavailable."}
            {" "}<button type="button" className="ghost-btn" onClick={() => controller.refreshNow()}>Retry</button></p> : null}
        {state.loading && !state.page ? <p role="status">Loading queue...</p> : null}
        {state.page && rows.length === 0 ? <div className="arc-empty">No queued tasks.</div> : null}
        <ol className="arc-queue-list" aria-label="Queued tasks" onDragLeave={(event) => {
            const rect = event.currentTarget.getBoundingClientRect();
            if (event.clientX >= rect.left && event.clientX <= rect.right
                && event.clientY >= rect.top && event.clientY <= rect.bottom) return;
            setHover(null);
        }}>
            {rows.map((row) => {
                const activeSource = dragSession.current?.id === row.id;
                return <li key={row.id} className="arc-queue-row" data-dragging={dragging === row.id || undefined}
                    data-drop={hover?.id === row.id ? hover.placement : undefined}
                    onDragOver={(event) => {
                        const id = dragSession.current?.id;
                        if (id === undefined || foreignDrag(event)) return;
                        const placement = placementAt(event);
                        if (busy || !changesOrder(id, row.id, placement)) {
                            setHover(null);
                            return;
                        }
                        event.preventDefault();
                        event.dataTransfer.dropEffect = "move";
                        setHover((current) => current?.id === row.id && current.placement === placement ? current : { id: row.id, placement });
                    }}
                    onDrop={(event) => {
                        const id = dragSession.current?.id;
                        if (id === undefined || foreignDrag(event)) return;
                        event.preventDefault();
                        const placement = placementAt(event);
                        const changes = changesOrder(id, row.id, placement);
                        finishDrag();
                        if (busy || !changes) return;
                        void reorder(id, row.id, placement);
                    }}>
                    <button type="button" className="arc-queue-grip" aria-label={`Drag ${row.title} to reorder`}
                        tabIndex={-1} disabled={locked && !activeSource} draggable={!locked || activeSource}
                        onDragStart={(event) => startDrag(event, row)} onDragEnd={finishDrag}>
                        <GripIcon />
                    </button>
                    <button type="button" className="arc-queue-task" onClick={() => onOpenTask(row.id)}>
                        <span>{row.title}</span> <span className="arc-meta">{row.shortId}</span>
                        {row.project ? <span className="badge" title={row.project}>{row.project}</span> : null}
                        <span className="arc-meta">{row.status.replaceAll("_", " ")}</span>
                    </button>
                    <div className="arc-queue-actions">
                        <button type="button" className="ghost-btn" aria-label={`Move ${row.title} up`}
                            disabled={busy || state.loading || (rows[0]?.id === row.id && state.backCount === 0)} onClick={() => void changeQueue(row.id, "up")}>↑</button>
                        <button type="button" className="ghost-btn" aria-label={`Move ${row.title} down`}
                            disabled={busy || state.loading || (rows[rows.length - 1]?.id === row.id && !state.page?.nextCursor)} onClick={() => void changeQueue(row.id, "down")}>↓</button>
                        <button type="button" className="ghost-btn" aria-label={`Remove ${row.title} from queue`}
                            disabled={busy || state.loading} onClick={() => void changeQueue(row.id, "remove")}>Remove</button>
                    </div>
                </li>;
            })}
        </ol>
        {listPagination(controller, state, "Queue", true)}
        </section>
    </main></div>;
}

function foreignDrag(event: DragEvent<HTMLElement>): boolean {
    return !Array.from(event.dataTransfer.types).includes(QUEUE_DRAG_TYPE);
}
