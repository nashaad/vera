import { useContext, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";

import { ArcBoard, type ArcBoardBinding } from "./ArcBoard.tsx";
import { useArcDesktop } from "./ArcDesktop.tsx";
import { ArcDisplay } from "./ArcDisplay.tsx";
import type { ArcEpicPickerSource } from "./EpicPicker.tsx";
import { ArcList, arcAge } from "./ArcList.tsx";
import { ArcNewTaskForm } from "./NewTaskForm.tsx";
import type { ArcTaskCreateSource } from "./create-source.ts";
import { ArcCreatedTaskContext } from "./create-focus.ts";
import { arcColumnMessage, arcDataMessage } from "./data-state.ts";
import {
    ArcTaskFilters,
    ArcTaskFilterSaveForm,
    DEFAULT_ARC_TASK_FILTER,
    resetArcTaskFilterTargets,
    type ArcSaveTaskFilter,
    type ArcTaskFilterChoices,
    type ArcTaskListOptions,
} from "./TaskFilters.tsx";
import type { ArcData, ArcDisplaySettings, ArcGroupBy, ArcTaskRow } from "./types.ts";

export interface ArcTasksPageProps<Key, Query> {
    readonly rows: ArcData<readonly ArcTaskRow[]>;
    readonly placePicker?: ReactNode;
    readonly alwaysShowPlace?: boolean;
    readonly display: ArcDisplaySettings;
    readonly onDisplayChange: (value: ArcDisplaySettings) => void;
    readonly onOpenTask: (id: string) => void;
    readonly board?: ArcBoardBinding<Key, ArcTaskRow, ArcTaskListOptions, Query>;
    readonly listPagination?: ReactNode;
    readonly listController?: {
        setQuery: (filter: ArcTaskListOptions) => void;
        refreshNow?: () => void;
    };
    readonly createSource?: ArcTaskCreateSource;
    readonly onRefreshTasks?: () => void;
    readonly onCheckTasks?: (signal: AbortSignal) => Promise<string>;
    readonly filterChoices?: ArcTaskFilterChoices;
    readonly epicSource?: ArcEpicPickerSource;
    readonly onFilterChange?: (filter: ArcTaskListOptions) => void;
    readonly onPlaceChange?: (place: string) => void;
    readonly onNewTask?: () => void;
    readonly onSaveFilter?: ArcSaveTaskFilter;
    readonly initialFilter?: ArcTaskListOptions;
    readonly queryUnavailableReason?: string;
    readonly groupUnavailableReason?: string | null;
    readonly availableGroups?: readonly ArcGroupBy[];
    readonly filtersUnavailableReason?: string;
    readonly showMetadataMessages?: boolean;
    readonly sessionUnavailable?: boolean;
    readonly staleUnavailable?: boolean;
    readonly now?: number;
}

export function openCreatedArcTask(id: string, close: () => void, open: (id: string) => void): void {
    close();
    open(id);
}

interface TaskRowProps {
    readonly row: ArcTaskRow;
    readonly display: ArcDisplaySettings;
    readonly onOpen: () => void;
    readonly now: number;
    readonly sessionUnavailable?: boolean;
    readonly alwaysShowPlace?: boolean;
}

function TaskRow({ row, display, onOpen, now, sessionUnavailable, alwaysShowPlace }: TaskRowProps) {
    const desktop = useArcDesktop();
    const show = (property: typeof display.properties[number]): boolean => display.properties.includes(property);
    let sessions: ReactNode;
    if (row.sessions.state !== "ready") {
        sessions = <span className="arc-meta">{arcDataMessage(row.sessions, "Sessions")}</span>;
    } else if (row.sessions.value.length === 0) {
        sessions = <span className="arc-meta">No sessions.</span>;
    } else {
        sessions = <span
            className="arc-sessions"
            aria-label={`Sessions: ${row.sessions.value.map((session) => session.title).join(", ")}`}
        >
            {row.sessions.value.map((session) => <span className="arc-avatar" key={session.id} title={session.title}>
                {session.title.slice(0, 1).toUpperCase()}
            </span>)}
        </span>;
    }
    const status = row.status.replaceAll("_", " ");
    const statusLabel = status.slice(0, 1).toUpperCase() + status.slice(1);
    const marker = desktop && (display.layout === "list" || display.groupBy !== "status") ? <span className="arc-task-status">
        <span className="arc-status" aria-hidden="true" />
        <span className="list-row-state">{statusLabel}</span>
    </span> : <span className="arc-status" title={statusLabel} aria-label={statusLabel} />;
    const title = <span className="arc-task-title">{row.title}</span>;
    const metadata = <>
        {show("id") ? <span className="arc-meta">{row.shortId}</span> : null}
        {show("priority") && row.priority !== undefined && row.priority > 0 ? <span className="badge">P{row.priority}</span> : null}
        {show("project") && row.project ? <span className="badge">{row.project}</span> : null}
        {show("project") && row.epic ? <span className="badge">{row.epic}</span> : null}
        {show("topic") && row.topic ? <span className="badge">{row.topic}</span> : null}
        {show("assignee") && row.assignee ? <span className="badge">{row.assignee}</span> : null}
        {show("sessions") && !sessionUnavailable ? sessions : null}
        {alwaysShowPlace || show("place") ? <span className="arc-meta">{row.place}</span> : null}
        {show("age") ? <span className="arc-meta" title={new Date(row.createdAt).toLocaleString()}>
            {arcAge(row.createdAt, now)}
        </span> : null}
    </>;
    return <button type="button" className="arc-task-row" data-arc-task={row.id} onClick={onOpen}>
        {desktop && display.layout === "board" ? <>
            {title}
            <span className="arc-task-card-meta">{marker}{metadata}</span>
        </> : <>{marker}{title}{metadata}</>}
    </button>;
}

export function ArcTasksPage<Key, Query>({
    rows, display, onDisplayChange, onOpenTask, board, listController, listPagination, createSource, onRefreshTasks, onCheckTasks, placePicker, alwaysShowPlace,
    filterChoices, epicSource, onFilterChange, onPlaceChange, onNewTask, onSaveFilter, initialFilter,
    queryUnavailableReason, groupUnavailableReason, availableGroups, filtersUnavailableReason,
    showMetadataMessages = true, sessionUnavailable = false, staleUnavailable = false, now = Date.now(),
}: ArcTasksPageProps<Key, Query>) {
    const desktop = useArcDesktop();
    const openCreatedTask = useContext(ArcCreatedTaskContext);
    const [filter, setFilter] = useState<ArcTaskListOptions>(() => ({ ...DEFAULT_ARC_TASK_FILTER, ...initialFilter }));
    const [place, setPlace] = useState("");
    const hasInitialFilter = useRef(initialFilter !== undefined);
    const currentFilter = useRef(filter);
    const filterCallback = useRef(onFilterChange);
    const filterTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
    useEffect(() => () => {
        if (filterTimer.current !== null) clearTimeout(filterTimer.current);
    }, []);
    currentFilter.current = filter;
    filterCallback.current = onFilterChange;
    const callbackConnected = onFilterChange !== undefined;
    useEffect(() => {
        if (!hasInitialFilter.current) return;
        resetArcTaskFilterTargets(currentFilter.current, { list: listController, board: board?.controller });
        filterCallback.current?.(currentFilter.current);
    }, [listController, board?.controller, callbackConnected]);
    const saveButton = useRef<HTMLButtonElement | null>(null);
    const [saving, setSaving] = useState(false);
    const [name, setName] = useState("");
    const [saveError, setSaveError] = useState<string>();
    const [creating, setCreating] = useState(false);
    const newTaskButton = useRef<HTMLButtonElement>(null);
    const restoreNewTask = useRef(false);
    useLayoutEffect(() => {
        if (!creating && restoreNewTask.current) {
            restoreNewTask.current = false;
            newTaskButton.current?.focus();
        }
    }, [creating]);
    const boardRefresh = board ? () => board.controller.refreshNow() : undefined;
    const listRefresh = listController?.refreshNow ? () => listController.refreshNow?.() : undefined;
    const currentRefresh = onRefreshTasks ?? (display.layout === "board" ? boardRefresh : listRefresh);
    const refreshTasks = currentRefresh ?? boardRefresh ?? listRefresh;
    const createUnavailable = onNewTask !== undefined ? undefined : createSource === undefined
        ? "Creating tasks is not available."
        : currentRefresh === undefined ? "Refreshing tasks is not available." : undefined;
    const items = rows.state === "ready" ? rows.value : [];
    const unavailable = queryUnavailableReason ?? (board ? undefined : "Grouping and ordering are not available.");
    const filterConnected = onFilterChange !== undefined || (display.layout === "board" ? board !== undefined : listController !== undefined);
    const metadata = !showMetadataMessages ? [] : [
        arcColumnMessage(items.map((row) => row.commentKinds), "Comment kinds"),
        arcColumnMessage(items.map((row) => row.sessions), "Sessions"),
        arcColumnMessage(items.map((row) => row.stale), "Stale status"),
        arcColumnMessage(items.map((row) => row.hasFiles), "Files"),
        arcColumnMessage(items.map((row) => row.createdByMe), "Creator"),
    ].filter((reason): reason is string => reason !== undefined);
    const groups = items.length ? [{ name: "Tasks", items }] : [];
    const changeFilter = (next: ArcTaskListOptions, debounce = false): void => {
        currentFilter.current = next;
        setFilter(next);
        if (filterTimer.current !== null) clearTimeout(filterTimer.current);
        const apply = () => {
            filterTimer.current = null;
            resetArcTaskFilterTargets(next, { list: listController, board: board?.controller });
            onFilterChange?.(next);
        };
        if (debounce) filterTimer.current = setTimeout(apply, 250);
        else apply();
    };
    const changePlace = (next: string): void => {
        setPlace(next);
        onPlaceChange?.(next);
    };
    const clearFilters = (): void => {
        changeFilter({ ...DEFAULT_ARC_TASK_FILTER });
        changePlace("");
    };
    const startSave = (): void => {
        setSaveError(undefined);
        setSaving(true);
    };
    const finishSave = (): void => {
        setName("");
        setSaving(false);
    };
    const renderTask = (row: ArcTaskRow) => <TaskRow
        row={row}
        display={display}
        now={now}
        sessionUnavailable={sessionUnavailable}
        alwaysShowPlace={alwaysShowPlace}
        onOpen={() => onOpenTask(row.id)}
    />;
    let content: ReactNode;
    if (display.layout === "board" && board) {
        content = <ArcBoard {...board} itemKey={(row) => row.id} renderCard={renderTask} hideSinglePage={desktop} />;
    } else if (display.layout === "board" || rows.state !== "ready") {
        const message = rows.state === "ready" ? "Board data is not loaded." : arcDataMessage(rows, "Tasks");
        content = <div className="arc-empty" role={rows.state === "failed" ? "alert" : "status"}>{message}</div>;
    } else if (groups.length === 0) {
        content = <div className="arc-empty">No tasks to show.</div>;
    } else {
        content = <ArcList groups={groups} layout="list" renderItem={renderTask} matchDisclosure={desktop} />;
    }
    return <div className="arc-page-scroll">
        <main className="arc-page">
            <header className="arc-heading">
                <h1>Tasks</h1>
                <div className="actions">
                    <ArcDisplay page="tasks" value={display} onChange={onDisplayChange} queryUnavailableReason={unavailable} groupUnavailableReason={groupUnavailableReason} availableGroups={availableGroups} />
                    <button
                        ref={newTaskButton}
                        className="solid-btn"
                        type="button"
                        disabled={createUnavailable !== undefined || creating}
                        title={createUnavailable}
                        onClick={() => {
                            if (onNewTask !== undefined) onNewTask();
                            else setCreating(true);
                        }}
                    >
                        New task
                    </button>
                </div>
            </header>
            {creating && createSource && refreshTasks ? <ArcNewTaskForm
                source={createSource}
                onCreated={(id, focusDestination) => {
                    refreshTasks();
                    openCreatedArcTask(id, () => setCreating(false), (taskId) => {
                        if (openCreatedTask) openCreatedTask(taskId, focusDestination);
                        else onOpenTask(taskId);
                    });
                }}
                onRefresh={(signal) => onCheckTasks ? onCheckTasks(signal) : refreshTasks()}
                onCancel={() => {
                    restoreNewTask.current = true;
                    setCreating(false);
                }}
            /> : null}
            <ArcTaskFilters
                filter={filter}
                place={place}
                placePicker={placePicker}
                choices={filterChoices}
                epicSource={epicSource}
                sessionUnavailable={sessionUnavailable}
                staleUnavailable={staleUnavailable}
                onChange={(next) => {
                    const previous = currentFilter.current;
                    const textChanged = previous.q !== next.q || previous.topic !== next.topic;
                    changeFilter(next, textChanged);
                }}
                onPlaceChange={changePlace}
                onClear={clearFilters}
                onSave={startSave}
                saveButtonRef={saveButton}
                disabledReason={filtersUnavailableReason}
            />
            {!filterConnected ? <p className="arc-meta">Filters are not connected.</p> : null}
            {showMetadataMessages && rows.state === "ready" ? [...new Set(metadata)].map((reason) => <p className="arc-meta" key={reason}>{reason}</p>) : null}
            {saving ? <ArcTaskFilterSaveForm
                name={name}
                filter={filter}
                display={display}
                error={saveError}
                onNameChange={setName}
                onSave={place ? undefined : onSaveFilter}
                onSaved={finishSave}
                onUnavailable={() => setSaveError(place
                    ? "This saved filter contains criteria or display settings that this page cannot use."
                    : "Saving filters is not available.")}
                onCancel={() => {
                    setSaving(false);
                    saveButton.current?.focus();
                }}
            /> : null}
            {content}
            {display.layout === "list" ? listPagination : null}
        </main>
    </div>;
}
