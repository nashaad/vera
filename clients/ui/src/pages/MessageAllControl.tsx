import { useId, useRef, useState, type FormEvent } from "react";

import type { DesktopBridge } from "../protocol/bridge.ts";
import type { SessionRow } from "../protocol/sessions.ts";
import { MessageAllSummary } from "../session/MessageAllSummary.tsx";
import { MESSAGE_ALL_NO_RECIPIENTS, messageAllRecipients, sendMessageAll, type MessageAllReport } from "../session/messageAll.ts";

export interface MessageAllControlProps {
    readonly rows: readonly SessionRow[];
    readonly bridge: Pick<DesktopBridge, "messageSessions"> | undefined;
}

export function MessageAllControl({ rows, bridge }: MessageAllControlProps) {
    const [open, setOpen] = useState(false);
    const [text, setText] = useState("");
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState<string>();
    const [report, setReport] = useState<MessageAllReport>();
    const sending = useRef(false);
    const reasonId = useId();
    const inputId = useId();
    const recipients = messageAllRecipients(rows);
    const unavailableReason = recipients.length === 0
        ? MESSAGE_ALL_NO_RECIPIENTS
        : bridge === undefined ? "Message all is unavailable in this window." : undefined;

    async function submit(event: FormEvent<HTMLFormElement>) {
        event.preventDefault();
        if (sending.current || unavailableReason !== undefined || bridge === undefined || text.trim().length === 0) return;
        sending.current = true;
        setBusy(true);
        setError(undefined);
        setReport(undefined);
        try {
            const result = await sendMessageAll(bridge, recipients, text);
            if ("kind" in result) {
                setError(result.reason);
                return;
            }
            setReport(result);
            setText("");
            setOpen(false);
        } finally {
            sending.current = false;
            setBusy(false);
        }
    }

    return (
        <div className="message-all">
            <button
                type="button"
                className="ghost-btn"
                disabled={unavailableReason !== undefined || busy}
                aria-describedby={unavailableReason === undefined ? undefined : reasonId}
                aria-expanded={open}
                onClick={() => setOpen(!open)}
            >
                Message all
            </button>
            {unavailableReason === undefined ? null : <p className="message-all-notice" id={reasonId}>{unavailableReason}</p>}
            {open ? (
                <form className="message-all-form" onSubmit={(event) => void submit(event)}>
                    <label htmlFor={inputId}>Message to all sessions</label>
                    <textarea
                        id={inputId}
                        rows={3}
                        autoFocus
                        value={text}
                        disabled={busy}
                        onChange={(event) => setText(event.currentTarget.value)}
                        onKeyDown={(event) => {
                            if (event.key === "Escape" && !busy) {
                                event.preventDefault();
                                setOpen(false);
                            }
                        }}
                    />
                    <button type="submit" className="solid-btn" disabled={busy || unavailableReason !== undefined || text.trim().length === 0}>Send</button>
                </form>
            ) : null}
            {error === undefined ? null : <p className="message-all-notice" role="alert">{error}</p>}
            {report === undefined ? null : <MessageAllSummary report={report} />}
        </div>
    );
}
