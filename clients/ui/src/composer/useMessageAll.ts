import { useRef, useState, type Dispatch, type SetStateAction } from "react";

import type { DesktopBridge } from "../protocol/bridge.ts";
import type { MessageSessionsOrigin } from "../protocol/message-sessions.ts";
import type { SessionRow } from "../protocol/sessions.ts";
import { messageAllHint, messageAllSubmission, parseMessageAllPrefix, type MessageAllReport, type MessageAllStagedContent } from "../session/messageAll.ts";
import { sendMessageAllToOpen, useMessageAllCount, type ListMessageAllPage } from "../session/messageAllList.ts";

interface MessageAllOptions {
    readonly bridge: Pick<DesktopBridge, "messageSessions">;
    readonly listAgents: ListMessageAllPage;
    readonly rows: readonly SessionRow[] | undefined;
    readonly active: boolean;
    readonly origin: MessageSessionsOrigin;
    readonly text: string;
    readonly setText: Dispatch<SetStateAction<string>>;
    readonly setNotice: (notice: string | undefined) => void;
    readonly setBusy: (busy: boolean) => void;
}

export function useMessageAll({ bridge, listAgents, rows, active, origin, text, setText, setNotice, setBusy }: MessageAllOptions) {
    const [report, setReport] = useState<MessageAllReport>();
    const sending = useRef(false);
    const isBroadcast = parseMessageAllPrefix(text) !== undefined;
    const count = useMessageAllCount(isBroadcast && active, rows, listAgents);
    const hint = isBroadcast && count !== undefined ? messageAllHint(count) : undefined;

    const submit = async (staged: MessageAllStagedContent): Promise<void> => {
        if (sending.current || !isBroadcast) return;
        setReport(undefined);
        const submission = messageAllSubmission(text, staged);
        if (submission.kind === "normal") return;
        if (submission.kind === "refused") {
            setNotice(submission.reason);
            return;
        }
        sending.current = true;
        setBusy(true);
        setNotice(undefined);
        try {
            const result = await sendMessageAllToOpen(listAgents, bridge, submission.text, origin);
            if ("kind" in result) setNotice(result.reason);
            else {
                setReport(result);
                setText((current) => current === text ? "" : current);
            }
        } finally {
            sending.current = false;
            setBusy(false);
        }
    };

    return { isBroadcast, hint, report, submit, isSending: () => sending.current, clearReport: () => setReport(undefined) };
}
