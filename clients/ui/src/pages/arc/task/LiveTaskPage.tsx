import { useContext, useEffect, useRef, useState } from "react";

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
import { TaskActivity } from "./TaskActivity.tsx";
import { TaskFields } from "./TaskFields.tsx";
import { TaskHistory } from "./TaskHistory.tsx";
import { TaskRelations } from "./TaskRelations.tsx";
import { TaskSessionButton } from "./TaskSessionButton.tsx";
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

    return (
        <div className="arc-page-scroll">
            <main className="arc-page">
                <header className="arc-heading">
                    <div className="arc-breadcrumb">Tasks / {task?.shortId ?? shortId}</div>
                    <div className="arc-task-header-actions">
                        <TaskSessionButton task={currentTask} />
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
                                        if (arcDraftIsDirty()) setConfirmArchive(true);
                                        else void current?.actions.archive();
                                    }
                                }}
                            >⋯</ArcCommandMenu>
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
                                        if (arcDraftIsDirty()) setConfirmArchive(true);
                                        else void current?.actions.archive();
                                    }}
                                >
                                    Archive
                                </button>
                            </div>
                        </details>}
                    </div>
                </header>
                {confirmArchive ? <ArcDraftWarning
                    title="Unsaved changes"
                    onCancel={() => setConfirmArchive(false)}
                    onDiscard={() => {
                        if (!discardArcDraft()) return;
                        setConfirmArchive(false);
                        void current?.actions.archive();
                    }}
                /> : null}
                {copyError ? <p role="alert">{copyError}</p> : null}
                <div className={desktop ? "models-tabs" : "arc-tabs"} role="tablist" aria-label="Task views">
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
                </div>
                {!current || (current.state.loading && !currentTask) ? <p role="status">Loading task.</p> : null}
                {current?.state.error ? <p role="alert">{current.state.error}</p> : null}
                {current?.state.notice ? <p role="alert">{current.state.notice}</p> : null}
                {current && !current.state.loading && !currentTask ? (
                    <button type="button" className={desktop ? "ghost-btn" : undefined} onClick={() => void current.actions.load()}>Retry task</button>
                ) : null}
                {rendered && task ? (
                    <div className="arc-detail" hidden={!currentTask}>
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
                            <TaskBodyEditor
                                taskId={task.id}
                                body={task.body}
                                bodyVersion={task.bodyVersion}
                                onSave={task.archivedAt ? undefined : saveBody}
                                onDirtyChange={onDirtyChange}
                                onDraftChange={onDraftChange}
                                readOnlyView={readOnlyBody}
                            />
                            <TaskHistory key={`history:${task.id}`} taskId={task.id} source={rendered.source} />
                            <TaskRelations
                                key={`relations:${task.id}`}
                                taskId={task.id}
                                source={rendered.source}
                                onOpenTask={onOpenTask}
                                onOpenSession={onOpenSession}
                                sessionIdsAsText={sessionIdsAsText}
                            />
                        </section>
                        <section role="tabpanel" aria-label="Activity" hidden={tab !== "activity"}>
                            {activityVisited ? (
                                <TaskActivity key={task.id} taskId={task.id} source={rendered.source} />
                            ) : null}
                        </section>
                    </div>
                ) : null}
            </main>
        </div>
    );
}
