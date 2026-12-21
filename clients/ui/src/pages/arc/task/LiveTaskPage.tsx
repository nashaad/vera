import { createPortal } from "react-dom";
import { ArcRecordContext, ArcRecordHeader } from "../ArcRecordSheet.tsx";
import { ArcDocument } from "../ArcDocument.tsx";
import type { PickedImages } from "../arc-image-upload.ts";
import { TaskRecordEditor } from "./TaskRecordEditor.tsx";
import { MoreIcon } from "../../../components/Icons.tsx";
import { useContext, useEffect, useLayoutEffect, useRef, useState } from "react";

import { ScopedTaskLink } from "../ScopedTaskLink.tsx";
import { ArcCommandMenu } from "../ArcCommandMenu.tsx";
import { useArcDesktop } from "../ArcDesktop.tsx";
import { useArcSources } from "../sources.tsx";
import { showToast } from "../../../overlays/toasts.ts";

import { TaskBodyEditor } from "../TaskBodyEditor.tsx";
import { ArcDraftWarning } from "../ArcDraftWarning.tsx";
import { arcDraftIsDirty, discardArcDraft } from "../draft-guard.ts";
import type { TaskBodyEditorProps } from "../TaskBodyEditor.tsx";
import type { Task } from "../../../../../../packages/arc/src/types.ts";
import type { ArcTaskPageSource } from "../types.ts";
import { ArcTaskTitleContext } from "./ArcTaskTitleContext.ts";
import { usePaneTab } from "../../../workbench/tab-context.tsx";
import { TaskActivity } from "./TaskActivity.tsx";
import { TaskFields } from "./TaskFields.tsx";
import { TaskHistory } from "./TaskHistory.tsx";
import { TaskRelations } from "./TaskRelations.tsx";
import { QueueTaskAction } from "./QueueTaskAction.tsx";
import { TaskActions, taskErrorMessage } from "./task-actions.ts";
import type { TaskActionsSnapshot } from "./task-actions.ts";

interface LiveTaskPageProps {
    taskId: string;
    shortId: string;
    source: ArcTaskPageSource;
    initialTask?: Task;
    onDirtyChange?: (dirty: boolean) => void;
    onDraftChange?: (body: string | null) => void;
    onTitleChange?: (title: string) => void;
    readOnlyBody?: boolean;
    onOpenTask?: (id: string) => void;
    onOpenSession?: (id: string) => void;
    sessionIdsAsText?: boolean;
    placeLabel?: string;
}

interface ActionsView {
    taskId: string;
    source: ArcTaskPageSource;
    actions: TaskActions;
    state: TaskActionsSnapshot;
}

export function LiveTaskPage({ taskId, shortId, source, initialTask, onDirtyChange, onDraftChange, onTitleChange, readOnlyBody, onOpenTask, onOpenSession, sessionIdsAsText, placeLabel }: LiveTaskPageProps) {
    const desktop = useArcDesktop();
    const paneTab = usePaneTab();
    const draftTabs = paneTab === undefined ? undefined : new Set([paneTab]);
    const record = useContext(ArcRecordContext);
    const headerTarget = useContext(ArcRecordHeader);
    const [editingRecord, setEditingRecord] = useState<"task" | "description" | null>(null);
    // Images dropped on the description read view, handed to the editor that opens for them.
    const [droppedImages, setDroppedImages] = useState<PickedImages>();
    function editTask() {
        setDroppedImages(undefined);
        setEditingRecord("task");
    }
    function editDescription(dropped?: PickedImages) {
        setDroppedImages(dropped);
        setEditingRecord("description");
    }
    const page = useRef<HTMLElement>(null);
    const editTrigger = useRef<HTMLButtonElement>(null);
    const focusAfterEdit = useRef<"heading" | "edit" | null>(null);
    useLayoutEffect(() => {
        if (editingRecord || !focusAfterEdit.current) return;
        const node = focusAfterEdit.current === "edit" ? editTrigger.current : page.current?.querySelector<HTMLElement>("h1");
        if (node) { if (focusAfterEdit.current === "heading") node.tabIndex = -1; node.focus(); }
        focusAfterEdit.current = null;
    }, [editingRecord]);
    const availability = useArcSources().availability?.state;
    const previousAvailability = useRef(availability);
    const reloadAfterReconnect = useRef(false);
    const setTaskTitle = useContext(ArcTaskTitleContext);
    const [view, setView] = useState<ActionsView | null>(null);
    const previousView = useRef<ActionsView | null>(null);
    const [tab, setTab] = useState<"task" | "activity">("task");
    const [activityVisited, setActivityVisited] = useState(false);
    const [copyError, setCopyError] = useState<string | null>(null);
    const [confirmArchive, setConfirmArchive] = useState(false);

    useEffect(() => {
        const actions = new TaskActions(taskId, source, initialTask);
        const update = () => setView({ taskId, source, actions, state: actions.snapshot() });
        const unsubscribe = actions.subscribe(update);
        update();
        if (!initialTask) void actions.load();
        return () => {
            unsubscribe();
            actions.dispose();
        };
    }, [taskId, source, initialTask]);

    const current = view?.source === source && view.taskId === taskId ? view : null;
    useEffect(() => {
        if (previousAvailability.current !== undefined && previousAvailability.current !== "ready" && availability === "ready") {
            reloadAfterReconnect.current = true;
        }
        previousAvailability.current = availability;
        if (reloadAfterReconnect.current && availability === "ready" && current && !current.state.busy) {
            reloadAfterReconnect.current = false;
            void current.actions.load();
        }
    }, [availability, current]);
    if (current?.state.task) previousView.current = current;
    const rendered = current?.state.task ? current : previousView.current;
    const task = rendered?.state.task ?? null;
    const currentTask = current?.state.task ?? null;
    useEffect(() => {
        if (desktop && currentTask) setTaskTitle?.(taskId, currentTask.title);
    }, [desktop, currentTask?.title, taskId, setTaskTitle]);
    useEffect(() => {
        if (currentTask) onTitleChange?.(currentTask.title);
    }, [currentTask?.title, onTitleChange]);
    const saveBody: TaskBodyEditorProps["onSave"] = async (body, baseVersion) => {
        if (!current) throw new Error("Task is not available for editing.");
        const updated = await current.actions.update({ body }, baseVersion);
        return { body: updated.body, bodyVersion: updated.bodyVersion };
    };

    async function copyId() {
        setCopyError(null);
        try {
            await navigator.clipboard.writeText(taskId);
            showToast("ID copied", "success");
        } catch (error) {
            setCopyError(`Could not copy ID: ${taskErrorMessage(error)}`);
        }
    }

    const header = editingRecord ? <span className="arc-edit-identity"><strong>Edit task</strong> <span>{task?.shortId ?? shortId}</span></span> : <header className="arc-heading">
                    <div className="arc-breadcrumb">{!record && "Tasks / "}{task?.project != null && task.projectName ? <>
                        <ScopedTaskLink scope={{ project: task.project, projectName: task.projectName }}>{task.projectName}</ScopedTaskLink> / {" "}
                        {task.epic != null && task.epicName ? <><ScopedTaskLink scope={{ project: task.project, projectName: task.projectName, epic: task.epic, epicName: task.epicName }}>{task.epicName}</ScopedTaskLink> / {" "}</> : null}
                    </> : null}{record ? <code>{task?.shortId ?? shortId}</code> : task?.shortId ?? shortId}</div>
                    <div className="arc-task-header-actions">
                        {record && !editingRecord && currentTask && !currentTask.archivedAt && <button ref={editTrigger} type="button" className="ghost-btn" onClick={editTask}>Edit task</button>}
                        {desktop && currentTask ? <QueueTaskAction taskId={currentTask.id} /> : null}
                        {desktop ? <div className="arc-task-menu">
                            <ArcCommandMenu
                                label="Task menu"
                                className="ghost-btn"
                                entries={[
                                    { kind: "item", label: "Copy ID", command: "copy" },
                                    { kind: "item", label: "Archive", command: "archive", disabled: !currentTask || current?.state.busy || currentTask.archivedAt !== null },
                                ]}
                                onRun={(command) => {
                                    if (command === "copy") void copyId();
                                    else if (command === "archive") {
                                        if (arcDraftIsDirty(draftTabs)) setConfirmArchive(true);
                                        else void current?.actions.archive();
                                    }
                                }}
                            ><MoreIcon /></ArcCommandMenu>
                        </div> : <details className="arc-task-menu" onKeyDown={(event) => {
                            if (event.key !== "Escape" || !event.currentTarget.open) return;
                            event.preventDefault();
                            event.stopPropagation();
                            event.currentTarget.open = false;
                            event.currentTarget.querySelector<HTMLElement>("summary")?.focus();
                        }}>
                            <summary aria-label="Task menu">⋯</summary>
                            <div className="arc-display-menu">
                                <button type="button" onClick={() => void copyId()}>Copy ID</button>
                                <button
                                    type="button"
                                    disabled={!currentTask || current?.state.busy || currentTask.archivedAt !== null}
                                    onClick={() => {
                                        if (arcDraftIsDirty(draftTabs)) setConfirmArchive(true);
                                        else void current?.actions.archive();
                                    }}
                                >
                                    Archive
                                </button>
                            </div>
                        </details>}
                    </div>
                </header>;
    const tabs = <div hidden={editingRecord !== null} className={desktop ? "models-tabs" : "arc-tabs"} role="tablist" aria-label="Task views">
                    <button type="button" role="tab" className={desktop ? "models-tab" : undefined} data-on={desktop ? tab === "task" : undefined} aria-selected={tab === "task"} onClick={() => setTab("task")}>
                        Task
                    </button>
                    <button
                        type="button"
                        role="tab"
                        className={desktop ? "models-tab" : undefined}
                        data-on={desktop ? tab === "activity" : undefined}
                        aria-selected={tab === "activity"}
                        onClick={() => {
                            setActivityVisited(true);
                            setTab("activity");
                        }}
                    >
                        Activity
                    </button>
                </div>;
    return (
        <div className="arc-page-scroll">
            <main className="arc-page" ref={page}>
                {headerTarget ? createPortal(header, headerTarget) : header}
                {confirmArchive ? <ArcDraftWarning
                    title="Unsaved changes"
                    tabs={draftTabs}
                    onCancel={() => setConfirmArchive(false)}
                    onDiscard={() => {
                        if (!discardArcDraft(draftTabs)) return;
                        setConfirmArchive(false);
                        void current?.actions.archive();
                    }}
                /> : null}
                {copyError ? <p role="alert">{copyError}</p> : null}
                {!record && tabs}
                {!current || (current.state.loading && !currentTask) ? <p role="status" data-loading="">Loading task.</p> : null}
                {current?.state.error ? <p role="alert">{current.state.error}</p> : null}
                {current?.state.notice ? <p role="alert">{current.state.notice}</p> : null}
                {current && !current.state.loading && !currentTask ? (
                    <button type="button" className={desktop ? "ghost-btn" : undefined} onClick={() => void current.actions.load()}>Retry task</button>
                ) : null}
                {editingRecord && current && currentTask && <TaskRecordEditor key={currentTask.id} task={currentTask} actions={current.actions}
                    description={editingRecord === "description"} droppedImages={droppedImages}
                    finish={(saved) => { focusAfterEdit.current = saved ? "heading" : "edit"; setDroppedImages(undefined); setEditingRecord(null); }} />}
                {!editingRecord && rendered && task ? (
                    <div className="arc-detail arc-reader-layout" data-activity={record && tab === "activity" || undefined} hidden={!currentTask}>
                        <TaskFields
                            key={task.id}
                            task={task}
                            source={rendered.source}
                            actions={rendered.actions}
                            busy={rendered.state.busy}
                            place={placeLabel ?? task.place}
                        />
                        {task.archivedAt ? <p role="status">This task is archived.</p> : null}
                        <section role="tabpanel" aria-label="Task" hidden={tab !== "task"}>
                            {record ? <ArcDocument label="Description" inputLabel="Task body" editing={false} value={task.body}
                                onEdit={task.archivedAt ? undefined : editDescription} onChange={() => {}} /> : <TaskBodyEditor
                                taskId={task.id}
                                body={task.body}
                                bodyVersion={task.bodyVersion}
                                onSave={task.archivedAt ? undefined : saveBody}
                                onDirtyChange={onDirtyChange}
                                onDraftChange={onDraftChange}
                                readOnlyView={readOnlyBody}
                            />}
                            <TaskRelations
                                key={`relations:${task.id}`}
                                taskId={task.id}
                                source={rendered.source}
                                onOpenTask={onOpenTask}
                                onOpenSession={onOpenSession}
                                sessionIdsAsText={sessionIdsAsText}
                            />
                            <TaskHistory key={`history:${task.id}`} taskId={task.id} source={rendered.source} />
                        </section>
                        <section role="tabpanel" aria-label="Activity" hidden={tab !== "activity"}>
                            {activityVisited ? (
                                <TaskActivity key={task.id} taskId={task.id} source={rendered.source} />
                            ) : null}
                        </section>
                    </div>
                ) : null}
                {record && !editingRecord && tabs}
            </main>
        </div>
    );
}
