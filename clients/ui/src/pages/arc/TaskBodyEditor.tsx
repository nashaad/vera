import { useEffect, useLayoutEffect, useRef, useState } from "react";

import { ArcDocument } from "./ArcDocument.tsx";
import type { ArcFieldHandle } from "./ArcMarkdownField.tsx";
import { Markdown } from "../../session/Markdown.tsx";
import { ChevronRightIcon } from "../../components/Icons.tsx";
import { useArcDesktop } from "./ArcDesktop.tsx";
import { usePaneTab } from "../../workbench/tab-context.tsx";
import { notifyArcDraft, registerArcDraft } from "./draft-guard.ts";
import { beginTaskBodySave, createTaskBodyDraft, editTaskBody, failTaskBodySave, finishTaskBodySave, hasTaskBodyConflict, isTaskBodyDirty, receiveTaskBody, validTaskBodyVersion } from "./task-body-draft.ts";
import type { TaskBodyDraft, TaskBodySnapshot } from "./task-body-draft.ts";

export interface TaskBodyEditorProps {
    readonly taskId: string;
    readonly body: string;
    readonly bodyVersion?: number;
    readonly onSave?: (body: string, baseVersion: number) => Promise<TaskBodySaveResult>;
    readonly onDirtyChange?: (dirty: boolean) => void;
    readonly onDraftChange?: (body: string | null) => void;
    readonly readOnlyView?: boolean;
}

export interface TaskBodySaveResult {
    readonly body: string;
    readonly bodyVersion: number;
}

export function TaskBodyEditor({ taskId, body, bodyVersion, onSave, onDirtyChange, onDraftChange, readOnlyView }: TaskBodyEditorProps) {
    const desktop = useArcDesktop();
    const tab = usePaneTab();
    const [draft, setDraft] = useState(() => createTaskBodyDraft({ taskId, body, bodyVersion }));
    const current = useRef(draft);
    const input = useRef<TaskBodySnapshot>({ taskId, body, bodyVersion });
    const [editing, setEditing] = useState(false);
    const [focusOnEdit, setFocusOnEdit] = useState(false);
    const [preview, setPreview] = useState(false);
    const callback = useRef(onDirtyChange);
    const draftCallback = useRef(onDraftChange);
    const mounted = useRef(false);
    const textarea = useRef<HTMLTextAreaElement>(null);
    const field = useRef<ArcFieldHandle>(null);
    const restoreFocus = useRef(false);
    useLayoutEffect(() => {
        if (!draft.saving && restoreFocus.current) {
            restoreFocus.current = false;
            (field.current ?? textarea.current)?.focus();
        }
    }, [draft.saving]);
    callback.current = onDirtyChange;
    draftCallback.current = onDraftChange;

    function update(next: TaskBodyDraft) {
        const wasDirty = isTaskBodyDirty(current.current);
        current.current = next;
        setDraft(next);
        const dirty = isTaskBodyDirty(next);
        if (dirty !== wasDirty) callback.current?.(dirty);
        draftCallback.current?.(dirty ? next.body : null);
        notifyArcDraft();
    }

    if (input.current.taskId !== taskId || input.current.body !== body || input.current.bodyVersion !== bodyVersion) {
        input.current = { taskId, body, bodyVersion };
        const next = receiveTaskBody(current.current, input.current);
        current.current = next;
        setDraft(next);
    }

    useEffect(() => {
        callback.current?.(isTaskBodyDirty(current.current));
    }, [onDirtyChange]);

    useEffect(() => {
        draftCallback.current?.(isTaskBodyDirty(draft) ? draft.body : null);
    }, [draft, onDraftChange]);

    useEffect(() => {
        mounted.current = true;
        const release = registerArcDraft({
            tab,
            isDirty: () => isTaskBodyDirty(current.current),
            isSaving: () => current.current.saving !== null,
            discard: () => update(createTaskBodyDraft(current.current.switchedTo ?? current.current.server)),
        });
        return () => { mounted.current = false; release(); };
    }, [tab]);

    async function save() {
        if (!onSave || input.current.taskId !== current.current.taskId) return;
        const next = beginTaskBodySave(current.current);
        if (next === current.current || !next.saving) return;
        const request = next.saving;
        const focused = document.activeElement;
        let moved = false;
        const trackFocus = (event: FocusEvent) => { if (event.target !== focused) moved = true; };
        document.addEventListener("focusin", trackFocus);
        update(next);
        try {
            const result = await onSave(request.body, request.baseVersion);
            if (!validTaskBodyVersion(result.bodyVersion) || typeof result.body !== "string") throw new Error("The save returned an invalid body or version.");
            if (mounted.current) {
                const settled = finishTaskBodySave(current.current, result);
                update(settled);
                if (desktop && !isTaskBodyDirty(settled)) setEditing(false);
            }
        } catch (error) {
            const detail = error instanceof Error ? error.message : typeof error === "string" ? error : "";
            if (mounted.current) update(failTaskBodySave(current.current, `Save failed: ${detail || "Try again."}`));
        } finally {
            document.removeEventListener("focusin", trackFocus);
            if (mounted.current) restoreFocus.current = !moved && (document.activeElement === document.body || document.activeElement === focused);
        }
    }

    const versionAvailable = validTaskBodyVersion(bodyVersion) && validTaskBodyVersion(draft.baseVersion);
    const editable = versionAvailable && onSave !== undefined && !draft.switchedTo;
    const dirty = isTaskBodyDirty(draft);
    if (desktop && !readOnlyView) return <ArcDocument label="Description" inputLabel="Task body" inputRef={field} autoFocus={focusOnEdit}
        editing={editing} value={draft.body} disabled={!editable || Boolean(draft.saving)}
        onEdit={editable ? () => { setFocusOnEdit(true); setEditing(true); } : undefined}
        onChange={(value) => update(editTaskBody(current.current, value))}>
        {editing ? <>
            <div className="arc-create-actions">
                <button type="button" className="solid-btn" disabled={!editable || !dirty || Boolean(draft.saving)} onClick={() => void save()}>Save</button>
                <button type="button" className="ghost-btn" disabled={Boolean(draft.saving)} onClick={() => {
                    update(createTaskBodyDraft(input.current));
                    setEditing(false);
                }}>Cancel</button>
                <span role="status">{draft.saving ? "Saving" : dirty ? "Unsaved changes" : "Saved"}</span>
            </div>
            {hasTaskBodyConflict(draft) ? <div role="alert">The server body changed since this draft began. Your draft and original version are preserved.
                <details><summary>Current server body</summary><pre>{draft.server.body}</pre></details>
            </div> : draft.error ? <p role="alert">{draft.error}</p> : null}
            {draft.switchedTo ? <p role="alert">Return to task {draft.taskId} to save this draft.</p> : null}
        </> : null}
    </ArcDocument>;
    return <div>
        <div className="arc-body-heading"><h2>Body</h2><button type="button" className="ghost-btn" aria-pressed={preview} onClick={() => setPreview(!preview)}>{preview ? "Edit" : "Preview"}</button></div>
        {!versionAvailable ? <p role="status">Read-only: a body version is required for a safe save.</p> : !onSave ? <p role="status">Read-only: saving is not available.</p> : null}
        {draft.switchedTo ? <p role="alert">The task changed while this draft was unsaved. Return to task {draft.taskId} to save it, or confirm leaving with your navigation control.</p> : null}
        {hasTaskBodyConflict(draft) ? <div role="alert"><p>The server body changed since this draft began. Your draft and original version are preserved.</p><details className={desktop ? "arc-group" : undefined}><summary className={desktop ? "arc-group-summary" : undefined}>{desktop ? <ChevronRightIcon className="arc-group-chevron" /> : null}Current server body</summary><pre>{draft.server.body}</pre></details></div> : null}
        {readOnlyView ? <pre role="textbox" aria-label="Task body" aria-readonly="true" aria-multiline="true" tabIndex={0}>{draft.body}</pre>
            : preview ? <div className="arc-preview"><Markdown text={draft.body} document /></div>
            : <textarea ref={textarea} aria-label="Task body" value={draft.body} readOnly={!editable} onChange={(event) => update(editTaskBody(current.current, event.target.value))} />}
        <div><span role="status">{draft.saving ? "Saving" : dirty ? "Unsaved changes" : "Saved"}</span> <button type="button" className={desktop ? "solid-btn" : undefined} disabled={!editable || !dirty || draft.saving !== null} onClick={() => void save()}>Save</button></div>
        {draft.error && !hasTaskBodyConflict(draft) ? <p role="alert">{draft.error}</p> : null}
    </div>;
}
