import { useId, useState, type FormEvent, type RefObject } from "react";

import type { DesktopBridge } from "../protocol/bridge.ts";
import { MessageAllSummary } from "../session/MessageAllSummary.tsx";
import type { MessageAllReport } from "../session/messageAll.ts";
import { sendMessageAllToOpen, type ListMessageAllPage } from "../session/messageAllList.ts";

export interface MessageAllActionProps {
    readonly count: number | undefined;
    readonly open: boolean;
    readonly busy: boolean;
    readonly unavailableReason: string | undefined;
    readonly reasonId: string;
    readonly onToggle: () => void;
}

export function MessageAllAction({ count, open, busy, unavailableReason, reasonId, onToggle }: MessageAllActionProps) {
    return (
        <button
            type="button"
            className="ghost-btn"
            disabled={busy || (!open && (count === undefined || unavailableReason !== undefined))}
            aria-describedby={unavailableReason === undefined ? undefined : reasonId}
            aria-expanded={open}
            onClick={onToggle}
        >
            Message all
        </button>
    );
}

export interface MessageAllControlProps {
    readonly count: number | undefined;
    readonly listAgents: ListMessageAllPage;
    readonly bridge: Pick<DesktopBridge, "messageSessions"> | undefined;
    readonly open: boolean;
    readonly busy: boolean;
    readonly unavailableReason: string | undefined;
    readonly reasonId: string;
    readonly sending: RefObject<boolean>;
    readonly setOpen: (open: boolean) => void;
    readonly setBusy: (busy: boolean) => void;
}

export function MessageAllControl({
    count, listAgents, bridge, open, busy, unavailableReason, reasonId, sending, setOpen, setBusy,
}: MessageAllControlProps) {
    const [text, setText] = useState("");
    const [error, setError] = useState<string>();
    const [report, setReport] = useState<MessageAllReport>();
    const inputId = useId();

    async function submit(event: FormEvent<HTMLFormElement>) {
        event.preventDefault();
        if (sending.current || count === undefined || unavailableReason !== undefined || bridge === undefined || text.trim().length === 0) return;
        sending.current = true;
        setBusy(true);
        setError(undefined);
        setReport(undefined);
        try {
            const result = await sendMessageAllToOpen(listAgents, bridge, text, { type: "work" });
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
            {unavailableReason === undefined ? null : <p className="message-all-notice" id={reasonId}>{unavailableReason}</p>}
            {open ? (
                <form className="message-all-form" onSubmit={(event) => void submit(event)} onKeyDown={(event) => {
                    if (event.key === "Escape") {
                        event.preventDefault();
                        event.stopPropagation();
                        if (!sending.current) setOpen(false);
                    }
                }}>
                    <label htmlFor={inputId}>Message to all active and recent sessions</label>
                    <textarea
                        id={inputId}
                        rows={3}
                        autoFocus
                        value={text}
                        disabled={busy}
                        onChange={(event) => setText(event.currentTarget.value)}
                    />
                    <div className="message-all-actions">
                        <button type="submit" className="solid-btn" disabled={busy || count === undefined || unavailableReason !== undefined || text.trim().length === 0}>Send</button>
                        <button type="button" className="ghost-btn" disabled={busy} onClick={() => { if (!sending.current) setOpen(false); }}>Cancel</button>
                    </div>
                </form>
            ) : null}
            {error === undefined ? null : <p className="message-all-notice" role="alert">{error}</p>}
            {report === undefined ? null : <MessageAllSummary report={report} />}
        </div>
    );
}
