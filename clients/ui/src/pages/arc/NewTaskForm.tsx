import { RecordStatusPicker } from "./RecordStatusPicker.tsx";
import { ArcRecordContext, useAskBeforeSheetCloses } from "./ArcRecordSheet.tsx";
import { createPortal } from "react-dom";
import { ArcDraftWarning } from "./ArcDraftWarning.tsx";
import { useContext, useEffect, useRef, useState, type ReactNode, type FormEvent } from "react";

import type { TaskScope } from "../routes.ts";
import type { ArcGroupBy, ArcTaskRow } from "./types.ts";
import type { Task, TaskInput, TaskStatus } from "../../../../../packages/arc/src/types.ts";
import { EpicPicker } from "./EpicPicker.tsx";
import { useArcSources } from "./sources.tsx";
import { ArcDocument } from "./ArcDocument.tsx";
import type { PickedImages } from "./arc-image-upload.ts";
import { ArcCreateActions } from "./ArcCreateActions.tsx";
import { AgentPicker } from "./AgentPicker.tsx";
import { ArcChoice } from "./ArcChoice.tsx";
import { useArcDesktop } from "./ArcDesktop.tsx";
import { ArcProjectPicker, type ArcProjectPickerChoice } from "./ProjectPicker.tsx";
import type { ArcCreateState } from "./create-request.ts";
import type { ArcTaskCreateSource } from "./create-source.ts";
import { prepareArcTaskCreate, submitArcCreateOnEnter } from "./create-validation.ts";
import type { ArcRequestBudget } from "./request-budget.ts";
import { useArcCreateRequest } from "./use-create-request.ts";
import { notifyArcDraft, registerArcDraft } from "./draft-guard.ts";
import { usePaneTab } from "../../workbench/tab-context.tsx";

export interface ArcNewTaskFormProps {
    readonly source: ArcTaskCreateSource;
    readonly initialScope?: TaskScope;
    readonly initialFilter?: import("./TaskFilters.tsx").ArcTaskListOptions;
    readonly initialGroup?: { row: Partial<ArcTaskRow>; by: ArcGroupBy };
    readonly initialTitle?: string;
    readonly onCreated: (id: string, focusDestination: boolean) => void;
    readonly onRefresh: (signal: AbortSignal) => void | string | Promise<void | string>;
    readonly onCancel: () => void;
    readonly budget?: ArcRequestBudget;
}

export interface ArcTaskCreateViewProps {
    hideHeading?: boolean;
    focusBody?: boolean;
    readonly source: ArcTaskCreateSource;
    readonly title: string;
    readonly body: string;
    readonly formTitle?: string;
    readonly footer?: ReactNode;
    readonly recordFields?: TaskRecordFieldsProps;
    readonly droppedImages?: PickedImages;
    readonly inheritedProject?: boolean;
    readonly priority: number;
    readonly project: ArcProjectPickerChoice | null;
    readonly state: ArcCreateState;
    readonly onTitleChange: (value: string) => void;
    readonly onBodyChange: (value: string) => void;
    readonly topic?: string;
    readonly onTopicChange?: (value: string) => void;
    readonly assignee?: string | null;
    readonly onAssigneeChange?: (id: string | null) => void;
    readonly onPriorityChange: (value: number) => void;
    readonly onProjectChange: (value: ArcProjectPickerChoice | null) => void;
    readonly onSubmit: () => void;
    readonly onRefresh: () => void;
    readonly onCancel: () => void;
    readonly budget?: ArcRequestBudget;
}

function TaskPriorityField({ priority, onPriorityChange, disabled }: Pick<ArcTaskCreateViewProps, "priority" | "onPriorityChange"> & { disabled: boolean }) {
    const desktop = useArcDesktop();
    const choice = <ArcChoice
        label="Task priority"
        value={String(priority)}
        display={priority === 0 ? "No priority" : `P${priority}`}
        choices={[{ value: "0", label: "No priority" }, ...[1, 2, 3, 4, 5].map((value) => ({ value: String(value), label: `P${value}` }))]}
        disabled={disabled}
        onChange={(value) => onPriorityChange(Number(value))}
    />;
    return desktop ? <div className="arc-create-field"><span>Priority</span>{choice}</div> : <label>Priority{choice}</label>;
}

export function ArcTaskCreateView(props: ArcTaskCreateViewProps) {
    const busy = props.state.phase === "waiting" || props.state.phase === "sending";
    const submit = (event: FormEvent<HTMLFormElement>): void => {
        event.preventDefault();
        props.onSubmit();
    };
    const projectPicker = <ArcProjectPicker
            source={props.source} defaultProject={!!props.onAssigneeChange}
            value={props.project}
            onChange={props.onProjectChange}
            budget={props.budget}
            disabled={busy || props.inheritedProject}
        />;
    const priority = <TaskPriorityField priority={props.priority} onPriorityChange={props.onPriorityChange} disabled={busy} />;
    return <form className="arc-create-form" aria-label={props.formTitle ?? "New task"} onSubmit={submit} noValidate>
        {!props.hideHeading && <h2>{props.formTitle ?? "New task"}</h2>}
        <div className={props.onAssigneeChange ? "arc-record-grid" : undefined}><div className="arc-form-document">
        <label>
            Title
            <input
                placeholder="Task title" aria-label="Task title"
                autoFocus
                value={props.title}
                maxLength={1024 * 1024}
                required
                disabled={busy}
                onChange={(event) => props.onTitleChange(event.target.value)}
                onKeyDown={(event) => submitArcCreateOnEnter(event, props.onSubmit)}
            />
        </label>
        {props.onAssigneeChange ? <ArcDocument label="Description" inputLabel="Task body" value={props.body}
            editing autoFocus={props.focusBody} disabled={busy} maxLength={256 * 1024} droppedImages={props.droppedImages} onChange={props.onBodyChange} /> : <label>
            Body
            <textarea
                aria-label="Task body"
                value={props.body}
                maxLength={256 * 1024}
                disabled={busy}
                onChange={(event) => props.onBodyChange(event.target.value)}
            />
        </label>}
        </div>
        <div className="arc-form-properties">
            {props.onAssigneeChange && <h3>Properties</h3>}
        {props.recordFields ? <TaskRecordFields {...props.recordFields} projectPicker={projectPicker} priority={priority}
            agent={props.onAssigneeChange && <div className="arc-create-field"><span>Agent</span>
            <AgentPicker value={props.assignee} disabled={busy} onChange={(id) => props.onAssigneeChange?.(id ?? null)} />
        </div>}
            topic={props.onTopicChange && <label>Topic<input placeholder="Add a topic" aria-label="Task topic" value={props.topic ?? ""} disabled={busy}
            onChange={(event) => props.onTopicChange?.(event.target.value)} /></label>} /> : <>{projectPicker}{priority}</>}
        </div></div>
        {props.footer ?? <ArcCreateActions
            kind="task"
            state={props.state}
            onRefresh={props.onRefresh}
            onCancel={props.onCancel}
        />}
    </form>;
}

export const taskStatuses: readonly TaskStatus[] = ["draft", "needs_breakdown", "ready", "in_progress", "blocked", "review", "done", "failed"];

export function formatTaskDay(value: string | number | null | undefined): string {
    if (value == null) return "None";
    return new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric", timeZone: "UTC" }).format(new Date(value));
}

export function taskDueTimestamp(day: string): string | null {
    return day ? day + "T23:59:59.999Z" : null;
}

export interface RecordFields {
    status: TaskStatus;
    epic: number | null;
    dueAt: string;
}

interface TaskRecordFieldsProps {
    fields: RecordFields;
    change: (patch: Partial<RecordFields>) => void;
    project?: number;
    inherited?: boolean;
    epicName?: string;
    place?: string;
    busy: boolean;
}

interface TaskRecordFieldSlots {
    projectPicker: ReactNode;
    agent: ReactNode;
    priority: ReactNode;
    topic: ReactNode;
}

function TaskRecordFields({ fields, change, project, inherited, epicName, place, busy, projectPicker, agent, priority, topic }: TaskRecordFieldsProps & TaskRecordFieldSlots) {
    const { arc } = useArcSources();
    const [host, setHost] = useState(place);
    useEffect(() => {
        if (place || !arc) return;
        let current = true;
        void arc.status().then((result) => { if (current && result.state === "ready") setHost(result.place); }, () => {});
        return () => { current = false; };
    }, [arc, place]);
    return <>
        <RecordStatusPicker value={fields.status} statuses={taskStatuses} disabled={busy} change={(status) => change({ status })} />
        {agent}{priority}{projectPicker}
        {arc && <div className="arc-create-field"><span>Epic</span><EpicPicker source={arc} value={fields.epic} selectedLabel={epicName} project={project}
            disabled={busy || inherited} onChange={(epic) => change({ epic: typeof epic === "number" ? epic : null })} /></div>}
        <label><span>Due date <small className="arc-meta">Optional</small></span><input aria-label="Due date" type="date" value={fields.dueAt} disabled={busy} onChange={(event) => change({ dueAt: event.target.value })} /></label>
        {topic}
        <label>Stored on<input readOnly value={host ?? "Connected host"} /></label>
    </>;
}

// Typed text that is not yet a task makes closing or leaving the tab ask first.
function useNewTaskDraft(dirty: boolean, phase: ArcCreateState["phase"], discard: () => void): () => void {
    const tab = usePaneTab();
    const created = useRef(false);
    const current = useRef({ dirty, phase, discard });
    current.current = { dirty, phase, discard };
    useEffect(() => registerArcDraft({
        tab,
        isDirty: () => current.current.dirty && !created.current,
        isSaving: () => current.current.phase === "sending",
        discard: () => current.current.discard(),
    }), [tab]);
    useEffect(() => notifyArcDraft(), [phase]);
    return () => { created.current = true; };
}

export function ArcNewTaskForm({ source, initialGroup, initialFilter, initialScope, initialTitle, onCreated, onRefresh, onCancel, budget }: ArcNewTaskFormProps) {
    const desktop = useArcDesktop();
    const { arc } = useArcSources();
    const focusMoved = useRef(false);
    const stopFocusWatch = useRef<() => void>(() => {});
    useEffect(() => () => stopFocusWatch.current(), []);
    const [title, setTitle] = useState(initialTitle ?? "");
    const [body, setBody] = useState("");
    const [topic, setTopic] = useState("");
    const [assignee, setAssignee] = useState<string | null>(initialGroup?.by === "assignee" ? initialGroup.row.assignee ?? null : initialFilter?.assignee ?? null);
    const [priority, setPriority] = useState(initialGroup?.by === "priority" ? initialGroup.row.priority ?? 0 : initialFilter?.priority ?? 0);
    const [fields, setFields] = useState<RecordFields>({
        status: initialGroup?.by === "status" ? initialGroup.row.status as TaskStatus : initialFilter?.status ?? "draft",
        epic: initialScope?.epic ?? (initialGroup?.by === "epic" ? initialGroup.row.epicKey ?? null : typeof initialFilter?.epic === "number" ? initialFilter.epic : null),
        dueAt: "",
    });
    const [project, setProject] = useState<ArcProjectPickerChoice | null>(initialScope ? { key: initialScope.project, name: initialScope.projectName } : initialGroup && ["project", "epic"].includes(initialGroup.by) && initialGroup.row.projectKey != null ? { key: initialGroup.row.projectKey, name: initialGroup.row.project ?? "" } : null);
    const projectTouched = useRef(false);
    const initialProject = initialFilter?.project;
    useEffect(() => {
        if (!desktop || !arc || initialScope || initialGroup?.row.projectKey != null) return;
        let current = true;
        void arc.getProject(initialProject ?? "General").then((item) => {
            if (current && item && !projectTouched.current) setProject({ key: item.key, name: item.name });
        }, () => {});
        return () => { current = false; };
    }, [arc, desktop, initialScope, initialProject, initialGroup?.row.projectKey]);
    const { request, state } = useArcCreateRequest<TaskInput, Task>({
        kind: "task",
        budget,
        send: (input) => source.createTask(input),
        validResult: (result) => typeof result?.id === "string" && result.id.length > 0,
        onCreated: (result) => {
            settleDraft();
            stopFocusWatch.current();
            onCreated(result.id, !focusMoved.current);
        },
    }, source);
    useEffect(() => {
        if (state.phase !== "waiting" && state.phase !== "sending") stopFocusWatch.current();
    }, [state.phase]);
    const cancel = (): void => {
        if (request.getState().phase === "sending") return;
        request.stop();
        onCancel();
    };
    const typed = [title, body, topic].some((text) => text.trim() !== "");
    const settleDraft = useNewTaskDraft(typed, state.phase, cancel);
    const [asking, setAsking] = useState(false);
    const record = useContext(ArcRecordContext);
    // In a sheet, one stray key or click would otherwise drop the typed text.
    const askFirst = (): boolean => {
        const ask = record && typed;
        if (ask) setAsking(true);
        return ask;
    };
    useAskBeforeSheetCloses(askFirst);
    const submit = (): void => {
        if (request.getState().phase !== "idle") {
            return;
        }
        const prepared = prepareArcTaskCreate({ title, body, priority, project: project?.key ?? null });
        if (prepared.error !== null) {
            request.setValidationError(prepared.error);
            return;
        }
        stopFocusWatch.current();
        focusMoved.current = false;
        const onFocus = () => { focusMoved.current = true; };
        document.addEventListener("focusin", onFocus);
        stopFocusWatch.current = () => document.removeEventListener("focusin", onFocus);
        request.submit({ ...prepared.input,
            ...(fields.status !== "draft" && { status: fields.status }),
            ...(fields.dueAt && { dueAt: taskDueTimestamp(fields.dueAt) }),
            ...(fields.epic != null && { epic: fields.epic }), ...(assignee && { assignee }), ...(topic.trim() && { topic: topic.trim() }) });
    };
    return <><ArcTaskCreateView hideHeading={record}
        source={source}
        title={title}
        body={body}
        recordFields={desktop ? { fields, change: (patch) => setFields((current) => ({ ...current, ...patch })),
            epicName: fields.epic != null && fields.epic === initialScope?.epic ? initialScope.epicName : undefined, project: project?.key, busy: state.phase === "waiting" || state.phase === "sending" } : undefined}
        topic={topic}
        onTopicChange={desktop ? (value) => { setTopic(value); request.clearError(); } : undefined}
        assignee={assignee}
        onAssigneeChange={desktop ? (id) => { setAssignee(id); request.clearError(); } : undefined}
        priority={priority}
        project={project}
        state={state}
        budget={budget}
        onTitleChange={(value) => {
            setTitle(value);
            request.clearError();
        }}
        onBodyChange={(value) => {
            setBody(value);
            request.clearError();
        }}
        onPriorityChange={(value) => {
            setPriority(value);
            request.clearError();
        }}
        onProjectChange={(value) => {
            projectTouched.current = true;
            setProject(value);
            setFields((current) => ({ ...current, epic: null }));
            request.clearError();
        }}
        onSubmit={submit}
        onRefresh={() => { void request.refresh(onRefresh); }}
        onCancel={() => { if (!askFirst()) cancel(); }}
    />
    {asking && createPortal(<ArcDraftWarning title="Discard task?" onCancel={() => setAsking(false)} onDiscard={cancel} />, document.body)}</>;
}
