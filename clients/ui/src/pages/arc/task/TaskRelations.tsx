import { ArcRecordContext } from "../ArcRecordSheet.tsx";
import { useContext, useLayoutEffect, useMemo, useRef, useState } from "react";

import type { ArcTaskSummary } from "../../../../../../packages/arc/src/types.ts";
import type { ArcTaskPageSource } from "../types.ts";
import { useArcDesktop } from "../ArcDesktop.tsx";
import { ListStatus } from "./ListStatus.tsx";
import { identifiedRowKey } from "./row-keys.ts";
import { addTaskDependency, createTaskPageRequests, removeTaskDependency } from "./section-requests.ts";
import { taskErrorMessage } from "./task-actions.ts";
import { useTaskPageList } from "./use-task-page-list.ts";

interface TaskRelationsProps {
    taskId: string;
    source: ArcTaskPageSource;
    onOpenTask?: (id: string) => void;
    onOpenSession?: (id: string) => void;
    sessionIdsAsText?: boolean;
}

function TaskLink({ task, onOpenTask }: { task: ArcTaskSummary; onOpenTask?: (id: string) => void }) {
    const desktop = useArcDesktop();
    return (
        <button
            type="button"
            className={desktop ? "ghost-btn" : undefined}
            disabled={onOpenTask === undefined}
            title={onOpenTask === undefined ? "Opening tasks is not available." : undefined}
            onClick={() => onOpenTask?.(task.id)}
        >
            <span className="arc-status" title={task.status} />
            <span className="arc-meta">{task.shortId}</span>
            {task.title}
        </button>
    );
}

export function TaskRelations({ taskId, source, onOpenTask, onOpenSession, sessionIdsAsText }: TaskRelationsProps) {
    const desktop = useArcDesktop();
    const record = useContext(ArcRecordContext);
    const requests = useMemo(() => createTaskPageRequests(source, taskId), [source, taskId]);
    const dependencies = useTaskPageList(requests.dependencies, true, identifiedRowKey);
    const subtasks = useTaskPageList(requests.subtasks, true, identifiedRowKey);
    const sessions = useTaskPageList(requests.sessions, true, identifiedRowKey);
    const [dependencyRef, setDependencyRef] = useState("");
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const [notice, setNotice] = useState<string | null>(null);
    const dependencyInput = useRef<HTMLInputElement>(null);
    const restoreFocus = useRef<(() => void) | null>(null);
    useLayoutEffect(() => {
        if (!busy && restoreFocus.current) {
            const focus = restoreFocus.current;
            restoreFocus.current = null;
            focus();
        }
    }, [busy]);

    async function addDependency() {
        const ref = dependencyRef.trim();
        if (!ref || busy) return;
        const alreadyVisible = dependencies.state.items.some((item) => item.id === ref || item.shortId === ref);
        const focused = document.activeElement;
        let moved = false;
        const trackFocus = (event: FocusEvent) => { if (event.target !== focused) moved = true; };
        document.addEventListener("focusin", trackFocus);
        setBusy(true);
        setError(null);
        setNotice(null);
        try {
            await addTaskDependency(source, taskId, ref, () => dependencies.list.refresh());
            setDependencyRef("");
            setNotice(alreadyVisible ? "Dependency was already present." : "Dependency added or already present.");
        } catch (failure) {
            setError(`Could not add dependency: ${taskErrorMessage(failure)}`);
        } finally {
            document.removeEventListener("focusin", trackFocus);
            restoreFocus.current = !moved && (document.activeElement === document.body || document.activeElement === focused)
                ? () => dependencyInput.current?.focus()
                : null;
            setBusy(false);
        }
    }

    async function removeDependency(ref: string, button: HTMLButtonElement) {
        if (busy) return;
        const row = button.closest("li");
        const next = row?.nextElementSibling?.querySelector<HTMLButtonElement>('button[aria-label^="Remove dependency "]');
        const previous = row?.previousElementSibling?.querySelector<HTMLButtonElement>('button[aria-label^="Remove dependency "]');
        const focused = document.activeElement;
        let moved = false;
        let removed = false;
        const trackFocus = (event: FocusEvent) => { if (event.target !== focused) moved = true; };
        document.addEventListener("focusin", trackFocus);
        setBusy(true);
        setError(null);
        setNotice(null);
        try {
            await removeTaskDependency(source, taskId, ref, () => dependencies.list.refresh());
            removed = true;
        } catch (failure) {
            setError(`Could not remove dependency: ${taskErrorMessage(failure)}`);
        } finally {
            document.removeEventListener("focusin", trackFocus);
            restoreFocus.current = !moved && (document.activeElement === document.body || document.activeElement === focused)
                ? () => {
                    const target = removed ? (next?.isConnected ? next : previous?.isConnected ? previous : dependencyInput.current) : button;
                    target?.focus();
                }
                : null;
            setBusy(false);
        }
    }

    const related = (
        <>
            <section aria-labelledby="arc-dependencies-heading">
                <h2 id="arc-dependencies-heading">Depends on</h2>
                <ul className="arc-detail-list">
                    {dependencies.state.items.map((dependency) => (
                        <li key={dependency.id} className="arc-detail-row">
                            <TaskLink task={dependency} onOpenTask={onOpenTask} />
                            <button
                                type="button"
                                className="ghost-btn"
                                aria-label={`Remove dependency ${dependency.shortId}`}
                                disabled={busy}
                                onClick={(event) => void removeDependency(dependency.id, event.currentTarget)}
                            >
                                Remove
                            </button>
                        </li>
                    ))}
                </ul>
                <ListStatus label="Dependencies" empty="No dependencies." {...dependencies} />
                <form
                    className="arc-task-inline-form"
                    onSubmit={(event) => {
                        event.preventDefault();
                        void addDependency();
                    }}
                >
                    <input
                        ref={dependencyInput}
                        aria-label="Dependency task ID"
                        placeholder="Task ID"
                        value={dependencyRef}
                        onChange={(event) => setDependencyRef(event.target.value)}
                    />
                    <button type="submit" className={desktop ? "ghost-btn" : undefined} disabled={busy || !dependencyRef.trim()}>Add dependency</button>
                </form>
                {error ? <p className="arc-meta" role="alert">{error}</p> : null}
                {notice ? <p className="arc-meta" role="status">{notice}</p> : null}
            </section>
            <section aria-labelledby="arc-subtasks-heading">
                <h2 id="arc-subtasks-heading">Sub-tasks</h2>
                <ul className="arc-detail-list">
                    {subtasks.state.items.map((task) => (
                        <li key={task.id}><TaskLink task={task} onOpenTask={onOpenTask} /></li>
                    ))}
                </ul>
                <ListStatus label="Sub-tasks" empty="No sub-tasks." {...subtasks} />
            </section>
        </>
    );
    const linked = (
            <section aria-labelledby="arc-sessions-heading">
                <h2 id="arc-sessions-heading">{record ? "Linked sessions" : "Sessions"}</h2>
                <ul className="arc-detail-list">
                    {sessions.state.items.map((session) => (
                        <li key={session.id}>
                            {sessionIdsAsText ? <span>{session.title || session.id}</span> : <button
                                type="button"
                                className={desktop ? "ghost-btn" : undefined}
                                disabled={onOpenSession === undefined}
                                title={onOpenSession === undefined ? "Opening sessions is not available." : undefined}
                                onClick={() => onOpenSession?.(session.id)}
                            >
                                {session.title || session.id}
                            </button>}
                        </li>
                    ))}
                </ul>
                <ListStatus label="Sessions" empty="No sessions." {...sessions} />
            </section>
    );
    return record ? <>{linked}<details><summary>Related tasks</summary>{related}</details></> : <>{related}{linked}</>;
}
