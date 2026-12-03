import { useEffect, useRef, useState, type FormEvent } from "react";

import type { Task, TaskInput } from "../../../../../packages/arc/src/types.ts";
import { ArcCreateActions } from "./ArcCreateActions.tsx";
import { ArcChoice } from "./ArcChoice.tsx";
import { useArcDesktop } from "./ArcDesktop.tsx";
import { ArcProjectPicker, type ArcProjectPickerChoice } from "./ProjectPicker.tsx";
import type { ArcCreateState } from "./create-request.ts";
import type { ArcTaskCreateSource } from "./create-source.ts";
import { prepareArcTaskCreate, submitArcCreateOnEnter } from "./create-validation.ts";
import type { ArcRequestBudget } from "./request-budget.ts";
import { useArcCreateRequest } from "./use-create-request.ts";

export interface ArcNewTaskFormProps {
    readonly source: ArcTaskCreateSource;
    readonly onCreated: (id: string, focusDestination: boolean) => void;
    readonly onRefresh: (signal: AbortSignal) => void | string | Promise<void | string>;
    readonly onCancel: () => void;
    readonly budget?: ArcRequestBudget;
}

export interface ArcTaskCreateViewProps {
    readonly source: ArcTaskCreateSource;
    readonly title: string;
    readonly body: string;
    readonly priority: number;
    readonly project: ArcProjectPickerChoice | null;
    readonly state: ArcCreateState;
    readonly onTitleChange: (value: string) => void;
    readonly onBodyChange: (value: string) => void;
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
    return <form className="arc-create-form" aria-label="New task" onSubmit={submit} noValidate>
        <h2>New task</h2>
        <label>
            Title
            <input
                aria-label="Task title"
                autoFocus
                value={props.title}
                maxLength={1024 * 1024}
                required
                disabled={busy}
                onChange={(event) => props.onTitleChange(event.target.value)}
                onKeyDown={(event) => submitArcCreateOnEnter(event, props.onSubmit)}
            />
        </label>
        <ArcProjectPicker
            source={props.source}
            value={props.project}
            onChange={props.onProjectChange}
            budget={props.budget}
            disabled={busy}
        />
        <TaskPriorityField priority={props.priority} onPriorityChange={props.onPriorityChange} disabled={busy} />
        <label>
            Body
            <textarea
                aria-label="Task body"
                value={props.body}
                maxLength={256 * 1024}
                disabled={busy}
                onChange={(event) => props.onBodyChange(event.target.value)}
            />
        </label>
        <ArcCreateActions
            kind="task"
            state={props.state}
            onRefresh={props.onRefresh}
            onCancel={props.onCancel}
        />
    </form>;
}

export function ArcNewTaskForm({ source, onCreated, onRefresh, onCancel, budget }: ArcNewTaskFormProps) {
    const focusMoved = useRef(false);
    const stopFocusWatch = useRef<() => void>(() => {});
    useEffect(() => () => stopFocusWatch.current(), []);
    const [title, setTitle] = useState("");
    const [body, setBody] = useState("");
    const [priority, setPriority] = useState(0);
    const [project, setProject] = useState<ArcProjectPickerChoice | null>(null);
    const { request, state } = useArcCreateRequest<TaskInput, Task>({
        kind: "task",
        budget,
        send: (input) => source.createTask(input),
        validResult: (result) => typeof result?.id === "string" && result.id.length > 0,
        onCreated: (result) => {
            stopFocusWatch.current();
            onCreated(result.id, !focusMoved.current);
        },
    }, source);
    useEffect(() => {
        if (state.phase !== "waiting" && state.phase !== "sending") stopFocusWatch.current();
    }, [state.phase]);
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
        request.submit(prepared.input);
    };
    return <ArcTaskCreateView
        source={source}
        title={title}
        body={body}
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
            setProject(value);
            request.clearError();
        }}
        onSubmit={submit}
        onRefresh={() => { void request.refresh(onRefresh); }}
        onCancel={() => {
            if (request.getState().phase === "sending") return;
            request.stop();
            onCancel();
        }}
    />;
}
