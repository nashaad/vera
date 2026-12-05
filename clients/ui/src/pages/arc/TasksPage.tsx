import { ViewEnvContext } from "../../views/env.tsx";
import { TaskResultFooter } from "./TaskResultFooter.tsx";
import { TaskBoardCard } from "./TaskBoardCard.tsx";
import { InspectorSplit } from "./InspectorSplit.tsx";
import { useArcSources } from "./sources.tsx";
import { ArcRecordSheet } from "./ArcRecordSheet.tsx";
import { useContext, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";

import { ArcBoard, type ArcBoardBinding } from "./ArcBoard.tsx";
import { useArcDesktop } from "./ArcDesktop.tsx";
import { AssignedAgent } from "./AgentPicker.tsx";
import { PlusIcon, SidebarRightIcon } from "../../components/Icons.tsx";
import { useOptionalDrag } from "../../workbench/drag.tsx";
import { DesktopTaskTable, Inspector, StatusMark } from "./DesktopTaskTable.tsx";
import { TaskViewNavigation, TaskViewNavigationContext } from "./TaskViewNavigation.tsx";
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
    readonly total?: number;
    readonly paged?: boolean;
    readonly listPagination?: ReactNode;
    readonly listController?: {
        setQuery: (filter: ArcTaskListOptions) => void;
        refreshNow?: () => void;
    };
    readonly moveTask?: (id: string, status: import("../../../../../packages/arc/src/types.ts").TaskStatus) => Promise<unknown>;
    readonly createSource?: ArcTaskCreateSource;
    readonly onRefreshTasks?: () => void;
    readonly onCheckTasks?: (signal: AbortSignal) => Promise<string>;
    readonly filterChoices?: ArcTaskFilterChoices;
    readonly epicSource?: ArcEpicPickerSource;
    readonly onInspectionChange?: (active: boolean) => void;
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
    readonly selected?: boolean;
    readonly now: number;
    readonly sessionUnavailable?: boolean;
    readonly alwaysShowPlace?: boolean;
}

function TaskRow({ row, display, onOpen, now, sessionUnavailable, alwaysShowPlace, selected }: TaskRowProps) {
    const desktop = useArcDesktop();
    const drag = useOptionalDrag();
    if (desktop && display.layout === "board") {
        return <TaskBoardCard row={row} display={display} onOpen={onOpen} now={now} alwaysShowPlace={alwaysShowPlace} selected={selected} />;
    }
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
        {show("assignee") && row.assignee ? <AssignedAgent id={row.assignee} /> : null}
        {show("sessions") && row.sessionCount ? <span className="arc-meta">{row.sessionCount} linked</span> : show("sessions") && !sessionUnavailable ? sessions : null}
        {alwaysShowPlace || show("place") ? <span className="arc-meta">{row.place}</span> : null}
        {show("age") ? <span className="arc-meta" title={new Date(row.createdAt).toLocaleString()}>
            {arcAge(row.createdAt, now)}
        </span> : null}
    </>;
    return <button type="button" className="arc-task-row" data-arc-task={row.id} data-status={row.status}
        draggable={drag !== undefined} onDragStart={(event) => drag?.start({ kind: "item", type: "arc.task", id: row.id }, event)} onClick={onOpen}>
        {marker}{title}{metadata}
    </button>;
}

export function ArcTasksPage<Key, Query>({
    rows, display, onDisplayChange, onOpenTask, board, listController, listPagination, paged, total, createSource, moveTask, onRefreshTasks, onCheckTasks, placePicker, alwaysShowPlace,
    filterChoices, epicSource, onInspectionChange, onFilterChange, onPlaceChange, onNewTask, onSaveFilter, initialFilter,
    queryUnavailableReason, groupUnavailableReason, availableGroups, filtersUnavailableReason,
    showMetadataMessages = true, sessionUnavailable = false, staleUnavailable = false, now = Date.now(),
}: ArcTasksPageProps<Key, Query>) {
    const desktop = useArcDesktop();
    const drag = useOptionalDrag();
    const navigation = useContext(TaskViewNavigationContext);
    const sessions = useContext(ViewEnvContext)?.connection.sessionRows;
    const workspace = desktop && !!navigation;
    const [groupSeed, setGroupSeed] = useState<Partial<ArcTaskRow>>();
    const [boardError, setBoardError] = useState("");
    const [inspecting, setInspecting] = useState(false);
    const [selected, setSelected] = useState("");
    const inspectorToggle = useRef<HTMLButtonElement>(null);
    function inspect(active: boolean) {
        setInspecting(active);
        onInspectionChange?.(active);
        if (!active) inspectorToggle.current?.focus();
    }
    function openRow(id: string) { setSelected(id); onOpenTask(id); }
    const openCreatedTask = useContext(ArcCreatedTaskContext);
    const [filter, setFilter] = useState<ArcTaskListOptions>(() => ({ ...DEFAULT_ARC_TASK_FILTER, ...initialFilter }));
    const [projectName, setProjectName] = useState("");
    const { arc } = useArcSources();
    const [epicName, setEpicName] = useState("");
    useEffect(() => {
        let current = true;
        setProjectName("");
        setEpicName("");
        if (arc && filter.project != null) void arc.getProject(filter.project).then((item) => { if (current && item) setProjectName(item.name); }, () => {});
        if (arc && filter.epic != null) void arc.getEpic(filter.epic).then((item) => { if (current && item) setEpicName(item.name); }, () => {});
        return () => { current = false; };
    }, [arc, filter.project, filter.epic]);
    const [externalPlace, setPlace] = useState("");
    const place = workspace ? filter.place ?? "" : externalPlace;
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
    const [modified, setModified] = useState(false);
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
        setModified(true);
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
        if (workspace) changeFilter({ ...currentFilter.current, place: next || undefined });
        else setPlace(next);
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
        selected={inspecting && row.id === (selected || items[0]?.id)}
        onOpen={() => openRow(row.id)}
    />;
    const filtered = Object.values(filter).some((value) => value !== undefined && value !== false && value !== "");
    const empty = <div className="arc-empty"><h3>{filtered ? "No matching tasks" : "No tasks yet"}</h3>
        <p>{filtered ? "Try another search or clear the filters." : "Create a task to start tracking work here."}</p>
        <button type="button" className="ghost-btn" onClick={filtered ? clearFilters : () => newTaskButton.current?.click()}>
            {filtered ? "Reset search and filters" : "New task"}
        </button></div>;
    let content: ReactNode;
    if (display.layout === "board" && board) {
        content = <ArcBoard {...board} total={total} empty={workspace ? empty : undefined} taskGrouping={workspace ? display.groupBy : undefined}
            addToGroup={workspace && createSource && display.groupBy !== "place" ? (key, label) => {
                const by = display.groupBy;
                setGroupSeed(by === "status" ? { status: String(key) } : by === "priority" ? { priority: Number(key) }
                    : by === "assignee" ? { assignee: key == null ? undefined : String(key) }
                    : by === "project" && key != null ? { project: label, projectKey: Number(key) }
                    : by === "epic" && key != null ? { epic: label, epicKey: Number(key) } : {});
                setCreating(true);
            } : undefined}
            dropInGroup={workspace && moveTask && display.groupBy === "status" ? (key, id) => {
                setBoardError("");
                void moveTask(id, key as import("../../../../../packages/arc/src/types.ts").TaskStatus).then(refreshTasks, (cause) => setBoardError(String(cause)));
            } : undefined} itemKey={(row) => row.id} renderCard={renderTask} hideSinglePage={desktop} />;
    } else if (display.layout === "board" || rows.state !== "ready") {
        const message = rows.state === "ready" ? "Board data is not loaded." : arcDataMessage(rows, "Tasks");
        content = <div className="arc-empty" role={rows.state === "failed" ? "alert" : "status"}>{message}</div>;
    } else if (groups.length === 0) {
        content = workspace ? empty : <div className="arc-empty">No tasks to show.</div>;
    } else if (navigation?.recent) {
        content = <div className="arc-recent-list" aria-label="Recent tasks">{items.map((row) =>
            <button type="button" className="arc-recent-row" data-arc-task={row.id} key={row.id}
                draggable={drag !== undefined} onDragStart={(event) => drag?.start({ kind: "item", type: "arc.task", id: row.id }, event)} onClick={() => openRow(row.id)}>
                <StatusMark status={row.status} /><span>{row.title}</span>
                <small title={new Date(row.updatedAt).toLocaleString()}>{arcAge(row.updatedAt, now)}</small>
            </button>)}</div>;
    } else if (workspace) {
        content = <DesktopTaskTable rows={items} display={display} now={now} inspecting={inspecting} closeInspector={() => inspect(false)} refresh={refreshTasks} showSessions={workspace || !sessionUnavailable} alwaysShowPlace={alwaysShowPlace} selected={selected} openTask={openRow}
            createInGroup={createSource && refreshTasks && !creating && display.groupBy !== "place" ? (row) => { setGroupSeed(row); setCreating(true); } : undefined} />;
    } else {
        content = <ArcList groups={groups} layout="list" renderItem={renderTask} matchDisclosure={desktop} />;
    }
    if (workspace && inspecting && display.layout === "board" && items.length) {
        const row = items.find((item) => item.id === selected) ?? items[0]!;
        content = <InspectorSplit inspector={<Inspector row={row} openTask={openRow} closeInspector={() => inspect(false)} refresh={refreshTasks} />}>{content}</InspectorSplit>;
    }
    const displayControl = <ArcDisplay page="tasks" value={display} onChange={onDisplayChange} queryUnavailableReason={unavailable} groupUnavailableReason={groupUnavailableReason} availableGroups={availableGroups} />;
    const scope = navigation?.scope && navigation.scope.project === filter.project ? { ...navigation.scope, epic: typeof filter.epic === "number" ? filter.epic : undefined, epicName: epicName || (filter.epic === navigation.scope.epic ? navigation.scope.epicName : undefined) } : undefined;
    const creation = creating && createSource && refreshTasks ? <ArcNewTaskForm
                source={createSource}
                initialFilter={filter} initialScope={scope}
                initialGroup={groupSeed && { row: groupSeed, by: display.groupBy }}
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
            /> : null;
    return <div className="arc-page-scroll">
        <main data-recent={navigation?.recent || undefined} className={workspace ? "arc-page arc-workspace arc-task-workspace" : "arc-page"}>
            <header className="arc-heading">
                <div>{scope && <div className="arc-work-crumb">{scope.projectName}{scope.epicName && <> / {scope.epicName}</>}</div>}<h1>Tasks</h1></div>
                <div className="actions">
                    {!desktop && displayControl}
                    <button
                        ref={newTaskButton}
                        className="solid-btn"
                        type="button"
                        disabled={createUnavailable !== undefined || creating}
                        title={createUnavailable}
                        onClick={() => {
                            if (onNewTask !== undefined) onNewTask();
                            else { setGroupSeed(undefined); setCreating(true); }
                        }}
                    >
                        {workspace && <PlusIcon />}New task
                    </button>
                </div>
            </header>
            {creating && workspace ? <ArcRecordSheet title="New task" close={() => {
                if (!document.querySelector('.arc-create-form button[type="submit"]:disabled')) setCreating(false);
            }}>{creation}</ArcRecordSheet> : creation}
            <ArcTaskFilters
                sessions={sessions}
                saveForm={saving ? <ArcTaskFilterSaveForm
                name={name}
                filter={filter}
                display={display}
                error={saveError}
                onNameChange={setName}
                onSave={place && !workspace ? undefined : onSaveFilter}
                onSaved={finishSave}
                onUnavailable={() => setSaveError(place
                    ? "This saved filter contains criteria or display settings that this page cannot use."
                    : "Saving filters is not available.")}
                onCancel={() => {
                    setSaving(false);
                    saveButton.current?.focus();
                }}
            /> : null}
                toolbarStart={<TaskViewNavigation filter={filter} removed={() => navigation?.open(undefined, currentFilter.current)} modified={modified} clearFilters={clearFilters} />}
                toolbarEnd={!navigation?.recent && <>{displayControl}{workspace && <button className="ghost-btn" type="button" ref={inspectorToggle} aria-label="Toggle task details" title="Task details" aria-pressed={inspecting} onClick={() => inspect(!inspecting)}><SidebarRightIcon /></button>}</>}
                sessionAssignments={desktop}
                filter={filter}
                place={place}
                placePicker={placePicker}
                projectSource={workspace ? createSource : undefined} epicName={epicName} projectName={projectName} onProjectName={setProjectName}
                scope={navigation?.scope}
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
                onClear={() => { changeFilter({ ...DEFAULT_ARC_TASK_FILTER, q: filter.q }); changePlace(""); }}
                onSave={startSave}
                saveButtonRef={saveButton}
                disabledReason={filtersUnavailableReason}
            />
            {!filterConnected ? <p className="arc-meta">Filters are not connected.</p> : null}
            {showMetadataMessages && rows.state === "ready" ? [...new Set(metadata)].map((reason) => <p className="arc-meta" key={reason}>{reason}</p>) : null}
            {boardError && <p role="alert">{boardError}</p>}
            {content}
            {display.layout === "list" ? listPagination : null}
            {workspace && display.layout === "list" && rows.state === "ready" && <TaskResultFooter count={items.length} total={total} paged={paged} />}
        </main>
    </div>;
}
