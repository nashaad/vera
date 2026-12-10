import { ScopedTaskLink } from "../ScopedTaskLink.tsx";
import { StatusMark } from "../DesktopTaskTable.tsx";
import { ArcRecordContext } from "../ArcRecordSheet.tsx";
import { formatTaskDay, taskStatuses } from "../NewTaskForm.tsx";
import { useContext, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";

import type { Task, TaskTransition } from "../../../../../../packages/arc/src/types.ts";
import { EpicPicker } from "../EpicPicker.tsx";
import { AgentPicker } from "../AgentPicker.tsx";
import { ArcChoice } from "../ArcChoice.tsx";
import { useArcDesktop } from "../ArcDesktop.tsx";
import type { ArcTaskPageSource } from "../types.ts";
import { ListStatus } from "./ListStatus.tsx";
import { projectRowKey } from "./row-keys.ts";
import { createTaskPageRequests } from "./section-requests.ts";
import { allowedTaskTransitions, TaskActions } from "./task-actions.ts";
import { useTaskPageList } from "./use-task-page-list.ts";

const transitionLabels: Record<TaskTransition, string> = {
    publish: "Publish",
    breakdown: "Needs breakdown",
    start: "Start",
    review: "Move to review",
    done: "Mark done",
    fail: "Mark failed",
    release: "Release",
    block: "Block",
    unblock: "Unblock",
};

function statusLabel(status: string): string {
    const label = status.replaceAll("_", " ");
    return label.slice(0, 1).toUpperCase() + label.slice(1);
}

interface TaskFieldsProps {
    task: Task;
    source: ArcTaskPageSource;
    actions: TaskActions;
    busy: boolean;
    place: string;
}

export function TaskFields({ task, source, actions, busy, place }: TaskFieldsProps) {
    const desktop = useArcDesktop();
    const record = useContext(ArcRecordContext);
    const Properties = record ? "aside" : "div";
    const [topicDraft, setTopicDraft] = useState<string | null>(null);
    const [editing, setEditing] = useState(false);
    const [title, setTitle] = useState(task.title);
    const titleButton = useRef<HTMLButtonElement>(null);
    const titleForm = useRef<HTMLFormElement>(null);
    const titleInput = useRef<HTMLInputElement>(null);
    const restoreTitle = useRef(false);
    const restoreTitleInput = useRef(false);
    const choiceTrigger = useRef<HTMLButtonElement | null>(null);
    const choiceWasBusy = useRef(false);
    const choiceMoved = useRef(false);
    const stopTrackingChoice = useRef<(() => void) | null>(null);
    useLayoutEffect(() => () => stopTrackingChoice.current?.(), []);
    useLayoutEffect(() => {
        if (busy && choiceTrigger.current) choiceWasBusy.current = true;
        if (!busy && choiceWasBusy.current) {
            if (!choiceMoved.current && (document.activeElement === document.body || document.activeElement === choiceTrigger.current)) choiceTrigger.current?.focus();
            stopTrackingChoice.current?.();
            stopTrackingChoice.current = null;
            choiceTrigger.current = null;
            choiceWasBusy.current = false;
        }
    }, [busy]);
    useLayoutEffect(() => {
        if (!busy && editing && restoreTitleInput.current) {
            restoreTitleInput.current = false;
            titleInput.current?.focus();
        }
    }, [busy, editing]);
    useLayoutEffect(() => {
        if (!editing && restoreTitle.current) {
            restoreTitle.current = false;
            titleButton.current?.focus();
        }
    }, [editing]);

    function closeTitle() {
        restoreTitle.current = document.activeElement === document.body || !!titleForm.current?.contains(document.activeElement);
        setEditing(false);
    }
    const requests = useMemo(() => createTaskPageRequests(source, task.id), [source, task.id]);
    const projects = useTaskPageList(requests.projects, true, projectRowKey);
    const epicSource = useMemo(() => source.listEpics ? { listEpics: source.listEpics.bind(source) } : undefined, [source]);
    const disabled = busy || task.archivedAt !== null;
    const selectedProject = task.project === null ? "" : String(task.project);
    const projectPresent = projects.state.items.some((project) => project.key === task.project);

    async function saveTitle() {
        const next = title.trim();
        if (!next || disabled) return;
        if (next === task.title) {
            closeTitle();
            return;
        }
        const focused = document.activeElement;
        let moved = false;
        const trackFocus = (event: FocusEvent) => { if (event.target !== focused) moved = true; };
        document.addEventListener("focusin", trackFocus);
        try {
            await actions.update({ title: next });
            restoreTitle.current = !moved && (document.activeElement === focused || document.activeElement === document.body);
            setEditing(false);
        } catch {
            if (!moved && (document.activeElement === focused || document.activeElement === document.body)) {
                if (titleInput.current && !busy) titleInput.current.focus();
                else restoreTitleInput.current = true;
            }
            return;
        } finally {
            document.removeEventListener("focusin", trackFocus);
        }
    }

    function property(name: string, value: ReactNode) {
        return record ? <div className="arc-read-property"><span>{name}</span><div>{value}</div></div> : value;
    }
    const projectName = projects.state.items.find((project) => project.key === task.project)?.name ?? task.projectName;
    return (
        <>
            {editing ? (
                <>
                    <h1 className="arc-visually-hidden">{task.title}</h1>
                    <form
                        ref={titleForm}
                        className="arc-task-inline-form"
                        onKeyDown={(event) => {
                            if (event.key === "Escape") {
                                event.preventDefault();
                                event.stopPropagation();
                                closeTitle();
                            }
                        }}
                        onSubmit={(event) => {
                            event.preventDefault();
                            void saveTitle();
                        }}
                    >
                        <input
                            ref={titleInput}
                            autoFocus
                            aria-label="Task title"
                            value={title}
                            maxLength={500}
                            onChange={(event) => setTitle(event.target.value)}
                        />
                        <button type="submit" className={desktop ? "solid-btn" : undefined} disabled={disabled || !title.trim()}>Save title</button>
                        <button type="button" className={desktop ? "ghost-btn" : undefined} onClick={closeTitle}>Cancel</button>
                    </form>
                </>
            ) : (
                <h1>
                    <button
                        ref={titleButton}
                        type="button"
                        className="arc-task-title-edit"
                        disabled={disabled}
                        title="Edit title"
                        onClick={() => {
                            setTitle(task.title);
                            setEditing(true);
                        }}
                    >
                        {task.title}
                    </button>
                </h1>
            )}
            <Properties className="arc-chips" aria-label={record ? "Task properties" : undefined} onClickCapture={(event) => {
                const target = event.target as HTMLElement;
                const menu = target.closest('[role="menu"]');
                if (target.closest('[role="menuitemradio"]') && menu) {
                    stopTrackingChoice.current?.();
                    choiceTrigger.current = menu.parentElement?.querySelector<HTMLButtonElement>('button[aria-haspopup="menu"]') ?? null;
                    choiceMoved.current = false;
                    const focused = document.activeElement;
                    let returningToTrigger = true;
                    const trackFocus = (focusEvent: FocusEvent) => {
                        if (focusEvent.target === focused) return;
                        if (returningToTrigger && focusEvent.target === choiceTrigger.current) {
                            returningToTrigger = false;
                            return;
                        }
                        returningToTrigger = false;
                        choiceMoved.current = true;
                    };
                    document.addEventListener("focusin", trackFocus);
                    stopTrackingChoice.current = () => document.removeEventListener("focusin", trackFocus);
                }
            }}>
                {record && <span className="arc-read-label">Status</span>}
                <span className="arc-state-control" data-status={task.status}>{record && <StatusMark status={task.status} />}<ArcChoice label="Status" value={record ? task.status : ""} display={statusLabel(task.status)} selected
                    choices={record ? taskStatuses.map((value) => ({ value, label: statusLabel(value) })) : [{ value: "", label: statusLabel(task.status) }, ...allowedTaskTransitions(task.status).map((transition) => ({ value: transition, label: transitionLabels[transition] }))]}
                    disabled={disabled || (!record && allowedTaskTransitions(task.status).length === 0)}
                    onChange={(value) => { if (record) void actions.update({ status: value as Task["status"] }).catch(() => {});
                        else if (value) void actions.transition(value as TaskTransition); }} /></span>
                {record && <h2>Properties</h2>}
                {property("Priority", <ArcChoice label="Priority" value={String(task.priority)} display={task.priority ? `P${task.priority}` : "No priority"}
                    choices={[{ value: "0", label: "No priority" }, ...[1, 2, 3, 4, 5].map((priority) => ({ value: String(priority), label: `P${priority}` }))]}
                    disabled={disabled} onChange={(value) => void actions.update({ priority: Number(value) }).catch(() => {})} />)}
                {desktop ? property("Agent", <AgentPicker showAvatar={record} value={task.assignee} disabled={disabled} onChange={(assignee) => {
                    if (assignee !== undefined && assignee !== task.assignee) void actions.update({ assignee }).catch(() => {});
                }} />) : null}
                {property("Project", record && task.project != null && projectName
                    ? <ScopedTaskLink scope={{ project: task.project, projectName }}>{projectName}</ScopedTaskLink>
                    : <ArcChoice label="Project" value={selectedProject} selected
                    display={task.project === null ? "No project" : projects.state.items.find((project) => project.key === task.project)?.name ?? task.projectName ?? `Project ${task.project}`}
                    choices={[{ value: "", label: "No project" }, ...(task.project !== null && !projectPresent ? [{ value: String(task.project), label: task.projectName ?? `Project ${task.project}` }] : []), ...projects.state.items.map((project) => ({ value: String(project.key), label: project.name }))]}
                    disabled={disabled || task.parent !== null || projects.state.status !== "ready"}
                    onChange={(value) => void actions.update({ project: value ? Number(value) : null }).catch(() => {})} />)}
                {property("Epic", record && task.epic != null && task.project != null && projectName && task.epicName
                    ? <ScopedTaskLink scope={{ project: task.project, projectName, epic: task.epic, epicName: task.epicName }}>{task.epicName}</ScopedTaskLink>
                    : epicSource && task.parent === null ? <EpicPicker
                    source={epicSource}
                    value={task.epic}
                    selectedLabel={task.epicName}
                    disabled={disabled}
                    onChange={(epic) => { if (epic !== undefined) void actions.update({ epic }).catch(() => {}); }}
                /> : task.epicName ? <span className="badge">{task.epicName}</span> : null)}
                {desktop && property("Topic", topicDraft === null ? <button className="ghost-btn" type="button" aria-label="Edit topic"
                    disabled={disabled} title={task.topic || undefined} onClick={() => setTopicDraft(task.topic)}><span>{record ? "" : "Topic · "}{task.topic || "Add topic"}</span></button> :
                    <form className="arc-topic-editor" onSubmit={async (event) => {
                        event.preventDefault();
                        if (disabled) return;
                        try {
                            await actions.update({ topic: topicDraft.trim() });
                            setTopicDraft(null);
                        } catch { /* The page displays the update error. */ }
                    }}>
                        <label>Topic<input autoFocus aria-label="Task topic" value={topicDraft} disabled={disabled}
                            onChange={(event) => setTopicDraft(event.target.value)} /></label>
                        <button className="ghost-btn" type="submit" disabled={disabled}>Save topic</button>
                        <button className="ghost-btn" type="button" disabled={disabled} onClick={() => setTopicDraft(null)}>Cancel</button>
                    </form>)}
                {desktop && property("Due date", <span className="arc-meta">{record ? "" : "Due date · "}{formatTaskDay(task.dueAt)}</span>)}
                {property("Stored on", <span className={desktop ? "arc-meta" : "badge"}>{record ? "" : "Stored on: "}{place}</span>)}
            </Properties>
            {projects.state.status !== "ready" || projects.state.nextCursor || projects.state.error || projects.state.capped ? (
                <ListStatus label="Projects" empty="No projects." {...projects} />
            ) : null}
        </>
    );
}
