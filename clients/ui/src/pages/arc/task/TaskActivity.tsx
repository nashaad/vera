import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { FormEvent } from "react";

import type { Author, CommentKind } from "../../../../../../packages/arc/src/types.ts";
import type { ArcTaskPageSource } from "../types.ts";
import { ArcChoice } from "../ArcChoice.tsx";
import { useArcDesktop } from "../ArcDesktop.tsx";
import { relativeTime } from "../../../protocol/sessions.ts";
import { ListStatus } from "./ListStatus.tsx";
import { arcImageText } from "../arc-image-text.ts";
import { eventRowKey, identifiedRowKey } from "./row-keys.ts";
import { createTaskPageRequests, postTaskComment } from "./section-requests.ts";
import { taskErrorMessage } from "./task-actions.ts";

const commentFileMessage = "Images and files cannot be added to comments yet. Add them to the task description.";
import { useTaskPageList } from "./use-task-page-list.ts";

export interface TaskActivityProps {
    taskId: string;
    source: ArcTaskPageSource;
}

function authorLabel(author: Author): string {
    return author.sessionId ? `${author.kind}: ${author.sessionId}` : author.kind;
}

export function TaskActivity({ taskId, source }: TaskActivityProps) {
    const desktop = useArcDesktop();
    const requests = useMemo(() => createTaskPageRequests(source, taskId), [source, taskId]);
    const comments = useTaskPageList(requests.comments, true, identifiedRowKey);
    const events = useTaskPageList(requests.events, true, eventRowKey);
    const [body, setBody] = useState("");
    const [commentKind, setCommentKind] = useState<CommentKind>("");
    const [saving, setSaving] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const [uncertain, setUncertain] = useState(false);
    const [refreshing, setRefreshing] = useState(false);
    const [refreshMessage, setRefreshMessage] = useState<string | null>(null);
    const commentInput = useRef<HTMLTextAreaElement>(null);
    const restoreComment = useRef(false);
    useLayoutEffect(() => {
        if (!saving && restoreComment.current) {
            restoreComment.current = false;
            commentInput.current?.focus();
        }
    }, [saving]);
    const generation = useRef(0);
    const identity = useRef({ source, taskId });
    if (identity.current.source !== source || identity.current.taskId !== taskId) {
        identity.current = { source, taskId };
        generation.current++;
        setBody("");
        setCommentKind("");
        setSaving(false);
        setError(null);
        setUncertain(false);
        setRefreshing(false);
        setRefreshMessage(null);
    }
    useEffect(() => () => {
        generation.current++;
    }, [source, taskId]);

    async function submit(event: FormEvent<HTMLFormElement>) {
        event.preventDefault();
        if (!body.trim() || saving || (desktop && uncertain)) return;
        const request = generation.current;
        const focused = document.activeElement;
        let moved = false;
        const trackFocus = (focusEvent: FocusEvent) => { if (focusEvent.target !== focused) moved = true; };
        document.addEventListener("focusin", trackFocus);
        setSaving(true);
        setError(null);
        setRefreshMessage(null);
        try {
            await postTaskComment(
                source,
                taskId,
                { body, commentKind },
                () => comments.list.refresh(),
                () => events.list.refresh(),
            );
            if (request !== generation.current) return;
            setBody("");
            setCommentKind("");
            setUncertain(false);
        } catch (cause) {
            if (request !== generation.current) return;
            const code = typeof cause === "object" && cause !== null && "code" in cause ? cause.code : null;
            const unknown = typeof cause === "object" && cause !== null && "outcomeUnknown" in cause && cause.outcomeUnknown === true;
            if (unknown || typeof code !== "string" || !["invalid_request", "not_found", "conflict", "too_large", "unavailable"].includes(code)) {
                setUncertain(true);
                setError(desktop
                    ? "The comment may have been added. Refresh comments before adding another comment."
                    : "The comment may have been added. Retry it unchanged or refresh comments before adding another comment.");
            } else {
                setUncertain(false);
                setError(`Could not add comment: ${taskErrorMessage(cause)}`);
            }
        } finally {
            document.removeEventListener("focusin", trackFocus);
            if (request === generation.current) {
                restoreComment.current = !moved && (document.activeElement === document.body || document.activeElement === focused);
                setSaving(false);
            }
        }
    }

    async function refreshComments() {
        if (refreshing) return;
        const request = generation.current;
        setRefreshing(true);
        setRefreshMessage(null);
        await comments.list.refresh();
        if (request !== generation.current) return;
        setRefreshing(false);
        if (comments.list.snapshot().status !== "ready") {
            setRefreshMessage("Refresh failed. Try again.");
            return;
        }
        setUncertain(false);
        setError(null);
        setRefreshMessage("Comments refreshed. Check the list before adding again.");
    }

    const kindPicker = <ArcChoice label="Comment kind" value={commentKind}
        display={({ "": "None", decided: "Decided", accepted: "Accepted", sent_back: "Sent back", finding: "Finding", status: "Status" })[commentKind]}
        choices={[{ value: "", label: "None" }, { value: "decided", label: "Decided" }, { value: "accepted", label: "Accepted" }, { value: "sent_back", label: "Sent back" }, { value: "finding", label: "Finding" }, { value: "status", label: "Status" }]}
        onChange={(value) => setCommentKind(value as CommentKind)} disabled={saving} />;

    return (
        <div className={desktop ? "arc-task-activity" : undefined}>
            <section aria-label="Comments">
                <h2>Comments</h2>
                {comments.state.items.length ? (
                    <ul className="arc-detail-list">
                        {comments.state.items.map((comment) => (
                            <li key={comment.id}>
                                <div className="arc-meta">
                                    <span>{comment.kind}{comment.commentKind ? ` (${comment.commentKind})` : ""}
                                        {" · "}{authorLabel(comment.author)}{" · "}
                                        <time dateTime={comment.createdAt} title={desktop ? new Date(comment.createdAt).toLocaleString() : undefined}>{desktop ? relativeTime(Date.parse(comment.createdAt), Date.now()) : comment.createdAt}</time></span>
                                </div>
                                <div style={{ whiteSpace: "pre-wrap" }}>{arcImageText(comment.body)}</div>
                            </li>
                        ))}
                    </ul>
                ) : null}
                <ListStatus label="Comments" empty="No comments." {...comments} />
                <form onSubmit={(event) => void submit(event)}>
                    {!desktop && <label>Comment kind{kindPicker}</label>}
                    <label>
                        Comment
                        <textarea
                            rows={4}
                            ref={commentInput}
                            value={body}
                            onChange={(event) => setBody(event.target.value)}
                            onPaste={(event) => {
                                if (Array.from(event.clipboardData.files).length === 0) return;
                                event.preventDefault();
                                setError(commentFileMessage);
                            }}
                            onDrop={(event) => {
                                if (!Array.from(event.dataTransfer.types).includes("Files")) return;
                                event.preventDefault();
                                setError(commentFileMessage);
                            }}
                            disabled={saving}
                            required
                        />
                    </label>
                    <div className="arc-comment-actions">
                    {desktop && <div className="arc-comment-kind"><span>Comment kind</span>{kindPicker}</div>}
                    <button className="solid-btn" type="submit" disabled={saving || (desktop && uncertain) || !body.trim()}>
                        {saving ? "Adding..." : "Add comment"}
                    </button></div>
                    {error ? <p role="alert">{error}</p> : null}
                    {uncertain ? <button type="button" disabled={refreshing} onClick={() => void refreshComments()}>{refreshing ? "Refreshing..." : "Refresh comments"}</button> : null}
                    {refreshMessage ? <p role="status">{refreshMessage}</p> : null}
                </form>
            </section>
            <section aria-label="Events">
                <h2>Events</h2>
                {events.state.items.length ? (
                    <ul className="arc-detail-list">
                        {events.state.items.map((entry) => (
                            <li key={entry.seq}>
                                <div className="arc-meta">
                                    <span>{desktop ? entry.kind.replaceAll("_", " ").replace(/^./, (letter) => letter.toUpperCase()) : entry.kind}{" · "}
                                        <time dateTime={entry.createdAt} title={desktop ? new Date(entry.createdAt).toLocaleString() : undefined}>{desktop ? relativeTime(Date.parse(entry.createdAt), Date.now()) : entry.createdAt}</time></span>
                                </div>
                                <div className="arc-event-title">{arcImageText(entry.payload.title)}</div>
                                {entry.payload.excerpt ? (
                                    <div className="arc-event-detail" style={{ whiteSpace: "pre-wrap" }}>{desktop && entry.kind === "status" ? entry.payload.excerpt.replaceAll("_", " ").replace(/^./, (letter) => letter.toUpperCase()) : arcImageText(entry.payload.excerpt)}</div>
                                ) : null}
                            </li>
                        ))}
                    </ul>
                ) : null}
                <ListStatus label="Events" empty="No events." {...events} />
            </section>
        </div>
    );
}
