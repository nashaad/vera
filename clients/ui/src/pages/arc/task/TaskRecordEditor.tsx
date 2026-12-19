import { useEffect, useRef, useState } from "react";
import type { Task, TaskInput } from "../../../../../../packages/arc/src/types.ts";
import { ArcTaskCreateView, taskDueTimestamp, type RecordFields } from "../NewTaskForm.tsx";
import type { PickedImages } from "../arc-image-upload.ts";
import { prepareArcTaskCreate } from "../create-validation.ts";
import { notifyArcDraft, registerArcDraft } from "../draft-guard.ts";
import { useArcSources } from "../sources.tsx";
import { usePaneTab } from "../../../workbench/tab-context.tsx";
import { taskErrorMessage, type TaskActions } from "./task-actions.ts";

export function TaskRecordEditor({ task, actions, finish, description, droppedImages }: { task: Task; actions: TaskActions; finish: (saved?: boolean) => void; description: boolean; droppedImages?: PickedImages }) {
    const { arc } = useArcSources();
    const tab = usePaneTab();
    const [base] = useState(task);
    const [draft, setDraft] = useState(task);
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState("");
    const root = useRef<HTMLDivElement>(null);
    const active = useRef(false);
    const dirty = useRef(false);
    const finishRef = useRef(finish);
    finishRef.current = finish;
    const fields: RecordFields = { status: draft.status, epic: draft.epic, dueAt: draft.dueAt?.slice(0, 10) ?? "" };
    const patch: Partial<TaskInput> = {};
    for (const key of ["title", "body", "status", "topic", "priority", "assignee", "project", "epic", "dueAt"] as const) {
        if (base[key] !== draft[key]) Object.assign(patch, { [key]: draft[key] });
    }
    dirty.current = Object.keys(patch).length > 0;
    useEffect(() => registerArcDraft({ tab, isDirty: () => dirty.current, isSaving: () => active.current, discard: () => finishRef.current() }), [tab]);
    function change(update: Partial<Task>) {
        setDraft((current) => ({ ...current, ...update }));
        setError("");
    }
    async function save() {
        if (active.current) return;
        const prepared = prepareArcTaskCreate(draft);
        if (prepared.error) { setError(prepared.error); return; }
        active.current = true;
        setBusy(true);
        notifyArcDraft();
        try {
            if (dirty.current) await actions.update(patch, base.bodyVersion);
            dirty.current = false;
            finish(true);
        } catch (cause) {
            setError(taskErrorMessage(cause));
        } finally {
            active.current = false;
            setBusy(false);
            notifyArcDraft();
        }
    }
    if (!arc) return null;
    return <div className="arc-task-record-editor" ref={root} onKeyDown={(event) => {
        if (event.key === "Escape" && !event.defaultPrevented && !active.current && !(event.target as HTMLElement).closest("dialog")) {
            event.preventDefault(); event.stopPropagation(); finish();
        }
    }}><ArcTaskCreateView hideHeading focusBody={description} droppedImages={droppedImages} formTitle="Edit task" source={arc.taskCreate} title={draft.title} body={draft.body}
        state={{ phase: busy ? "sending" : "idle", message: error || null }} project={draft.project == null ? null : { key: draft.project, name: draft.projectName ?? "" }}
        inheritedProject={draft.parent !== null} priority={draft.priority} topic={draft.topic} assignee={draft.assignee}
        onTitleChange={(title) => change({ title })} onBodyChange={(body) => change({ body })}
        onTopicChange={(topic) => change({ topic })} onAssigneeChange={(assignee) => change({ assignee })}
        onProjectChange={(project) => change({ project: project?.key ?? null, projectName: project?.name ?? null, epic: null })}
        onPriorityChange={(priority) => change({ priority })} onRefresh={() => {}} onSubmit={() => void save()} onCancel={finish}
        recordFields={{ fields, change: (update) => change({ ...update, ...(update.dueAt !== undefined && { dueAt: taskDueTimestamp(update.dueAt) }) }),
            epicName: draft.epic === base.epic ? base.epicName ?? undefined : undefined, project: draft.project ?? undefined,
            inherited: draft.parent !== null, place: draft.place, busy }}
        footer={<>{error && <p role="alert">{error}</p>}<div className="arc-create-actions"><button type="button" className="ghost-btn" disabled={busy} onClick={() => finish()}>Cancel</button>
            <button type="submit" className="solid-btn" disabled={busy}>Save</button></div></>} /></div>;
}
