import { useEffect, type ReactNode } from "react";

import { PROJECT_CHAT_FORWARDED_SOURCE } from "../../../../src/model/forwarded-source.ts";
import { BranchIcon, PencilIcon, RewindArrowIcon } from "../components/Icons.tsx";
import { BUSY_ACTION_REASON, IMAGE_REWIND_REASON, messageBoundaryId } from "./message-action-rules.ts";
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
    return from === PROJECT_CHAT_FORWARDED_SOURCE
        ? <div className="user-forwarded">Forwarded from project chat</div>
        : null;
}

export function UserMessage({ block, first, busy, controls, state: current, actionPending }: UserMessageProps) {
    const images = (block.attachments?.length ?? 0) > 0;
    const editing = current?.kind === "edit";
    const action = (kind: MessageActionKind, label: string, detail: string, icon: ReactNode) => {
        const reason = actionPending ? "Finish the current message action first." : busy ? BUSY_ACTION_REASON : images && kind !== "fork" ? IMAGE_REWIND_REASON : undefined;
        const description = reason === undefined ? detail : `${detail} ${reason}`;
        return <button type="button" className="icon-button message-action" aria-label={label} aria-description={description} aria-disabled={reason !== undefined}
            onClick={() => { if (reason === undefined) controls?.start(kind, block); }}>
            {icon}
            <span className="message-action-tooltip" aria-hidden="true"><span className="message-action-tooltip-title">{label}</span><span>{description}</span></span>
        </button>;
    };
    return (
        <div className={first ? "user-message first" : "user-message"}>
            {editing ? (
                <div className="message-editor">
                    <textarea aria-label="Edit message" autoFocus value={current.text} disabled={current.stage === "applying" || current.stage === "sending"} onChange={(event) => controls?.changeText(event.target.value)}
                        onKeyDown={(event) => { if (event.key === "Escape" && !event.nativeEvent.isComposing) { event.preventDefault(); controls?.cancel(); } }} />
                    <div className="message-editor-footer">
                        <span>{current.plan === undefined ? (current.stage === "previewing" ? "Checking later messages…" : "The later message count is unavailable.") : `${Math.max(0, current.plan.setAsideMessageCount - 1)} later ${current.plan.setAsideMessageCount === 2 ? "message" : "messages"} will be set aside.`} Files are not rolled back.</span>
                        {current.stage === "editing" && current.plan === undefined ? <button type="button" className="session-button" onClick={controls?.retryPreview}>Retry preview</button> : null}
                        <button type="button" className="session-button" disabled={current.stage === "applying" || current.stage === "sending"} onClick={() => controls?.cancel()}>Cancel</button>
                        <button type="button" className="session-button session-button-danger" disabled={current.stage !== "editing" || current.plan === undefined || current.text.trim() === "" || busy} onClick={() => controls?.confirmEdit()}>Save and send</button>
                    </div>
                    {current.error === undefined ? null : <p className="session-notice session-notice-error" role="alert">{current.error}</p>}
                </div>
            ) : first ? (
                <div className="user-turn" data-find-entry={block.entryId}>{forwardedLabel(block.forwardedFrom)}{block.text}<SentImageCards attachments={block.attachments ?? []} /></div>
            ) : (
                <div className="user-bubble-row">
                    <div className="user-bubble" data-find-entry={block.entryId}>{forwardedLabel(block.forwardedFrom)}{block.text}<SentImageCards attachments={block.attachments ?? []} /></div>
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

export function MessageActionDialog({ actions, busy }: { readonly actions: MessageActions; readonly busy: boolean }) {
    const { state, controls } = actions;
    const visible = state?.kind === "rewind" && (state.stage === "confirming" || state.stage === "applying");
    useEffect(() => {
        if (!visible) return undefined;
        const onKey = (event: KeyboardEvent): void => {
            if (event.key === "Escape") { event.preventDefault(); controls.cancel(); }
        };
        window.addEventListener("keydown", onKey);
        return () => window.removeEventListener("keydown", onKey);
    }, [visible, controls]);
    if (!visible || state === undefined) return null;
    const waiting = state.stage === "applying";
    return (
        <div className="sheet-scrim" onClick={(event) => { if (event.target === event.currentTarget) controls.cancel(); }}>
            <div className="sheet session-sheet" role="dialog" aria-modal="true" aria-label="Rewind to this message?">
                <div className="sheet-head"><span className="session-sheet-title">Rewind to this message?</span></div>
                <div className="sheet-body session-sheet-body">
                    {state.plan === undefined ? null : <p className="session-sheet-text">Keeps {state.plan.keptMessageCount} {state.plan.keptMessageCount === 1 ? "message" : "messages"} and sets aside {state.plan.setAsideMessageCount} {state.plan.setAsideMessageCount === 1 ? "message" : "messages"}. The selected prompt is added to the composer; any existing draft stays. Files are not rolled back.</p>}
                    {state.error === undefined ? null : <p className="session-notice session-notice-error" role="alert">{state.error}</p>}
                    <div className="session-sheet-foot-row">
                        <button type="button" className="session-button" disabled={waiting} onClick={controls.cancel}>Cancel</button>
                        <button type="button" className="session-button session-button-danger" disabled={waiting || busy || state.plan === undefined} onClick={controls.confirm}>{waiting ? "Working…" : "Rewind"}</button>
                    </div>
                </div>
            </div>
        </div>
    );
}
