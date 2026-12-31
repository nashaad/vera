import { useEffect, useRef, useState, type ReactNode } from "react";

import { PROJECT_CHAT_FORWARDED_SOURCE } from "../../../../src/model/forwarded-source.ts";
import { useDefaultAction } from "../overlays/useDefaultAction.ts";
import { BranchIcon, InfoIcon, PencilIcon, RewindArrowIcon } from "../components/Icons.tsx";
import { BUSY_ACTION_REASON, editEnterAction, IMAGE_REWIND_REASON, messageBoundaryId } from "./message-action-rules.ts";
import { exactWhen, formatWhen } from "./message-time.ts";
import type { UserBlock } from "./model.ts";
import { SentImageCards } from "./SentImageCards.tsx";
import type { MessageActionControls, MessageActionKind, MessageActionState, MessageActions } from "./useMessageActions.ts";

interface UserMessageProps {
    readonly block: UserBlock;
    readonly first: boolean;
    readonly busy: boolean;
    readonly controls?: MessageActionControls;
    readonly state?: MessageActionState;
    readonly actionPending: boolean;
}

export function forwardedLabel(from: string | undefined): ReactNode {
    if (from === PROJECT_CHAT_FORWARDED_SOURCE) return <div className="user-forwarded">Forwarded from project chat</div>;
    // Any other source names the thread a relayed message came from.
    return from === undefined || from === "" ? null : <div className="user-forwarded user-forwarded-thread" title={from}>{`> ${from}`}</div>;
}

export function UserMessage({ block, first, busy, controls, state: current, actionPending }: UserMessageProps) {
    const images = (block.attachments?.length ?? 0) > 0;
    const editing = current?.kind === "edit";
    const editor = useRef<HTMLTextAreaElement>(null);
    useEffect(() => {
        if (editing && current?.stage === "editing") editor.current?.focus();
    }, [editing, current?.stage]);
    const action = (kind: MessageActionKind, label: string, detail: string, icon: ReactNode) => {
        const reason = actionPending ? "Finish the current message action first." : busy ? BUSY_ACTION_REASON : images && kind !== "fork" ? IMAGE_REWIND_REASON : undefined;
        const description = reason === undefined ? detail : `${detail} ${reason}`;
        return <button type="button" className="icon-button message-action" aria-label={label} aria-description={description} aria-disabled={reason !== undefined}
            onClick={() => { if (reason === undefined) controls?.start(kind, block); }}>
            {icon}
            <span className="message-action-tooltip" aria-hidden="true"><span className="message-action-tooltip-title">{label}</span><span>{description}</span></span>
        </button>;
    };
    const planSummary = current?.plan === undefined
        ? current?.stage === "previewing" ? "Checking later messages…" : "The later message count is unavailable."
        : `${Math.max(0, current.plan.setAsideMessageCount - 1)} later ${current.plan.setAsideMessageCount === 2 ? "message" : "messages"} will be set aside.`;
    const hint = `Enter saves. Shift+Enter adds a line. ${planSummary} Files are not rolled back.`;
    return (
        <div className={first ? "user-message first" : "user-message"}>
            {editing ? (
                <div className="message-editor">
                    <textarea ref={editor} aria-label="Edit message" autoFocus value={current.text} disabled={current.stage === "applying" || current.stage === "sending"} onChange={(event) => controls?.changeText(event.target.value)}
                        onKeyDown={(event) => {
                            if (event.key === "Escape" && !event.nativeEvent.isComposing && current.stage !== "confirming") { event.preventDefault(); controls?.cancel(); return; }
                            if (event.key !== "Enter") return;
                            const action = editEnterAction({ shift: event.shiftKey, composing: event.nativeEvent.isComposing,
                                ready: current.stage === "editing" && current.plan !== undefined && current.text.trim() !== "" && !busy });
                            if (action === "passthrough") return;
                            event.preventDefault();
                            if (action === "submit") controls?.requestEdit();
                        }} />
                    <div className="message-editor-footer">
                        <span className="message-editor-hint" role="note" tabIndex={0} aria-label={hint} title={hint}><InfoIcon /></span>
                        {current.stage === "editing" && current.plan === undefined ? <button type="button" className="message-editor-text" onClick={controls?.retryPreview}>Retry preview</button> : null}
                        <button type="button" className="message-editor-text" disabled={current.stage === "applying" || current.stage === "sending"} onClick={() => controls?.cancel()}>Cancel</button>
                        <button type="button" className="message-editor-save" disabled={current.stage !== "editing" || current.plan === undefined || current.text.trim() === "" || busy} onClick={() => controls?.requestEdit()}>Save</button>
                    </div>
                    {current.error === undefined ? null : <p className="session-notice session-notice-error" role="alert">{current.error}</p>}
                </div>
            ) : first ? (
                <div className="user-turn" data-find-entry={block.entryId}>{forwardedLabel(block.forwardedFrom)}{block.text}<SentImageCards attachments={block.attachments ?? []} blockKey={block.key} /></div>
            ) : (
                <div className="user-bubble-row">
                    <div className="user-bubble" data-find-entry={block.entryId}>{forwardedLabel(block.forwardedFrom)}{block.text}<SentImageCards attachments={block.attachments ?? []} blockKey={block.key} /></div>
                </div>
            )}
            {controls === undefined || editing || messageBoundaryId(block.entryId) === undefined ? null : (
                <div className="user-message-actions">
                    <span className="when" title={exactWhen(block.at)}>{formatWhen(block.at)}</span>
                    {action("fork", "Fork from here", `Starts a new session from this point. This one stays as it is.${images ? " Images are not copied." : ""}`, <BranchIcon />)}
                    {action("rewind", "Rewind to here", "Takes this message and everything after it out of the conversation. Files are not rolled back.", <RewindArrowIcon />)}
                    {action("edit", "Edit", "Saving sends this as your latest message and restarts from here. Files are not rolled back.", <PencilIcon />)}
                </div>
            )}
        </div>
    );
}

interface EditConfirmDialogProps {
    readonly state: MessageActionState;
    readonly busy: boolean;
    readonly controls: MessageActionControls;
}

function EditConfirmDialog({ state, busy, controls }: EditConfirmDialogProps) {
    // Mounted only while the confirmation is open, so the checkbox starts clear every time.
    const [dontShowAgain, setDontShowAgain] = useState(false);
    const close = (): void => controls.dismissEditConfirm();
    return (
        <div className="sheet-scrim" onClick={(event) => { if (event.target === event.currentTarget) close(); }}>
            <div className="sheet edit-confirm" role="dialog" aria-modal="true" aria-labelledby="message-edit-confirm-title">
                <h2 className="edit-confirm-title" id="message-edit-confirm-title">Rewind and send this edit?</h2>
                <p className="edit-confirm-text">Your edit replaces the original message and takes everything after it out of the conversation. This can't be undone.</p>
                <div className="edit-confirm-foot">
                    <label className="edit-confirm-check">
                        <input type="checkbox" checked={dontShowAgain} onChange={(event) => setDontShowAgain(event.currentTarget.checked)} />
                        <span>Don't show again</span>
                    </label>
                    <button type="button" className="edit-confirm-cancel" autoFocus onClick={close}>Cancel</button>
                    <button type="button" className="edit-confirm-action" disabled={busy || state.plan === undefined} onClick={() => controls.confirmEdit(dontShowAgain)}>Rewind and send</button>
                </div>
            </div>
        </div>
    );
}

export function MessageActionDialog({ actions, busy }: { readonly actions: MessageActions; readonly busy: boolean }) {
    const { state, controls } = actions;
    const editConfirming = state?.kind === "edit" && state.stage === "confirming";
    const dialog = useRef<HTMLDivElement>(null);
    const visible = editConfirming || (state?.kind === "rewind" && (state.stage === "confirming" || state.stage === "applying"));
    useEffect(() => {
        if (!visible) return undefined;
        const onKey = (event: KeyboardEvent): void => {
            if (event.key !== "Escape") return;
            event.preventDefault();
            if (editConfirming) controls.dismissEditConfirm();
            else controls.cancel();
        };
        window.addEventListener("keydown", onKey);
        return () => window.removeEventListener("keydown", onKey);
    }, [visible, editConfirming, controls]);
    useDefaultAction(dialog, visible && !editConfirming && state?.plan !== undefined);
    if (!visible || state === undefined) return null;
    if (editConfirming) return <EditConfirmDialog state={state} busy={busy} controls={controls} />;
    const waiting = state.stage === "applying";
    return (
        <div className="sheet-scrim" onClick={(event) => { if (event.target === event.currentTarget) controls.cancel(); }}>
            <div ref={dialog} className="sheet session-sheet" role="dialog" aria-modal="true" aria-label="Rewind to this message?">
                <div className="sheet-head"><span className="session-sheet-title">Rewind to this message?</span></div>
                <div className="sheet-body session-sheet-body">
                    {state.plan === undefined ? null : <p className="session-sheet-text">Keeps {state.plan.keptMessageCount} {state.plan.keptMessageCount === 1 ? "message" : "messages"} and sets aside {state.plan.setAsideMessageCount} {state.plan.setAsideMessageCount === 1 ? "message" : "messages"}. The selected prompt is added to the composer; any existing draft stays. Files are not rolled back.</p>}
                    {state.error === undefined ? null : <p className="session-notice session-notice-error" role="alert">{state.error}</p>}
                    <div className="session-sheet-foot-row">
                        <button type="button" className="session-button" disabled={waiting} onClick={controls.cancel}>Cancel</button>
                        <button type="button" className="session-button session-button-danger" data-default-action disabled={waiting || busy || state.plan === undefined} onClick={controls.confirm}>{waiting ? "Working…" : "Rewind"}</button>
                    </div>
                </div>
            </div>
        </div>
    );
}
