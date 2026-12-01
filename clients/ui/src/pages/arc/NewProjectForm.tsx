import { useEffect, useRef, useState, type FormEvent, type RefObject } from "react";

import type { Project, ProjectInput } from "../../../../../packages/arc/src/types.ts";
import { ArcCreateActions } from "./ArcCreateActions.tsx";
import type { ArcCreateState } from "./create-request.ts";
import type { ArcProjectCreateSource } from "./create-source.ts";
import { prepareArcProjectCreate, submitArcCreateOnEnter } from "./create-validation.ts";
import type { ArcRequestBudget } from "./request-budget.ts";
import { useArcCreateRequest } from "./use-create-request.ts";

interface ProjectFocusWatch {
    target: HTMLElement | null;
    origin: Element | null;
    moved: boolean;
    cleanup: () => void;
    kind: "submit" | "refresh";
}

export interface ArcNewProjectFormProps {
    readonly source: ArcProjectCreateSource;
    readonly onCreated: (project: Project) => void;
    readonly onRefresh: (signal: AbortSignal) => void | string | Promise<void | string>;
    readonly onCancel: () => void;
    readonly onSubmitStart?: () => void;
    readonly budget?: ArcRequestBudget;
}

export interface ArcProjectCreateViewProps {
    readonly name: string;
    readonly nameRef?: RefObject<HTMLInputElement | null>;
    readonly brief: string;
    readonly targetDate: string;
    readonly state: ArcCreateState;
    readonly onNameChange: (value: string) => void;
    readonly onBriefChange: (value: string) => void;
    readonly onTargetDateChange: (value: string) => void;
    readonly onSubmit: () => void;
    readonly onRefresh: (button: HTMLButtonElement) => void;
    readonly onCancel: () => void;
}

export function ArcProjectCreateView(props: ArcProjectCreateViewProps) {
    const busy = props.state.phase === "waiting" || props.state.phase === "sending";
    const submit = (event: FormEvent<HTMLFormElement>): void => {
        event.preventDefault();
        props.onSubmit();
    };
    return <form className="arc-create-form" aria-label="New project" onSubmit={submit} noValidate>
        <h2>New project</h2>
        <label>
            Name
            <input
                aria-label="Project name"
                ref={props.nameRef}
                autoFocus
                value={props.name}
                maxLength={1024 * 1024}
                required
                disabled={busy}
                onChange={(event) => props.onNameChange(event.target.value)}
                onKeyDown={(event) => submitArcCreateOnEnter(event, props.onSubmit)}
            />
        </label>
        <label>
            Brief
            <textarea
                aria-label="Project brief"
                value={props.brief}
                maxLength={64 * 1024}
                disabled={busy}
                onChange={(event) => props.onBriefChange(event.target.value)}
            />
        </label>
        <label>
            Target date
            <input
                aria-label="Project target date"
                type="date"
                value={props.targetDate}
                disabled={busy}
                onChange={(event) => props.onTargetDateChange(event.target.value)}
            />
        </label>
        <ArcCreateActions
            kind="project"
            state={props.state}
            onRefresh={props.onRefresh}
            onCancel={props.onCancel}
        />
    </form>;
}

export function ArcNewProjectForm({ source, onCreated, onRefresh, onCancel, onSubmitStart, budget }: ArcNewProjectFormProps) {
    const nameRef = useRef<HTMLInputElement | null>(null);
    const focusWatch = useRef<ProjectFocusWatch | null>(null);
    useEffect(() => () => focusWatch.current?.cleanup(), []);
    const watchFocus = (kind: "submit" | "refresh", target: HTMLElement | null): void => {
        focusWatch.current?.cleanup();
        const origin = document.activeElement;
        const watch = { target, origin, moved: false, kind, cleanup: () => document.removeEventListener("focusin", onFocus) };
        const onFocus = (event: FocusEvent) => { if (event.target !== origin) watch.moved = true; };
        focusWatch.current = watch;
        document.addEventListener("focusin", onFocus);
    };
    const [name, setName] = useState("");
    const [brief, setBrief] = useState("");
    const [targetDate, setTargetDate] = useState("");
    const { request, state } = useArcCreateRequest<ProjectInput, Project>({
        kind: "project",
        budget,
        send: async (input) => {
            const reply = await source.createProject(input);
            if (!reply.ok && reply.code === "conflict" && reply.message === "Record already exists") {
                return { ...reply, message: `A project named "${input.name}" already exists.` };
            }
            return reply;
        },
        validResult: (result) => Number.isSafeInteger(result?.key)
            && result.key > 0
            && typeof result.name === "string"
            && result.name.length > 0,
        onCreated,
    }, source);
    useEffect(() => {
        const watch = focusWatch.current;
        if (!watch) return;
        const finished = watch.kind === "submit"
            ? state.phase !== "waiting" && state.phase !== "sending"
            : !state.refreshing;
        if (!finished) return;
        watch.cleanup();
        focusWatch.current = null;
        if ((watch.kind === "refresh" || state.phase === "idle") && !watch.moved
            && (document.activeElement === document.body || document.activeElement === watch.origin)) {
            watch.target?.focus();
        }
    }, [state]);
    const submit = (): void => {
        if (request.getState().phase !== "idle") {
            return;
        }
        const prepared = prepareArcProjectCreate({ name, brief, targetDate });
        if (prepared.error !== null) {
            request.setValidationError(prepared.error);
            return;
        }
        onSubmitStart?.();
        watchFocus("submit", nameRef.current);
        request.submit(prepared.input);
    };
    return <ArcProjectCreateView
        name={name}
        nameRef={nameRef}
        brief={brief}
        targetDate={targetDate}
        state={state}
        onNameChange={(value) => {
            setName(value);
            request.clearError();
        }}
        onBriefChange={(value) => {
            setBrief(value);
            request.clearError();
        }}
        onTargetDateChange={(value) => {
            setTargetDate(value);
            request.clearError();
        }}
        onSubmit={submit}
        onRefresh={(button) => {
            watchFocus("refresh", button);
            void request.refresh(onRefresh);
        }}
        onCancel={() => {
            if (request.getState().phase === "sending") return;
            request.stop();
            onCancel();
        }}
    />;
}
