import { useState } from "react";
import { createPortal } from "react-dom";

import { useViewEnvironment } from "../views/env.tsx";
import { closeBackgroundTasks, openBackgroundTasks, useBackgroundTasksOpen } from "./backgroundTasksPanel.ts";
import { BackgroundTasksSheet } from "./BackgroundTasksSheet.tsx";
import { elapsedText } from "./LiveStatus.tsx";
import { useBackgroundTaskCount, useNow } from "./useBackgroundTasks.ts";
import "./BackgroundTasks.css";

// The title bar indicator, drawn only while something runs, and the panel it opens.
export function BackgroundTasks() {
    const { connection, backgroundCommands } = useViewEnvironment();
    const count = useBackgroundTaskCount(backgroundCommands, connection.phase === "attached");
    const open = useBackgroundTasksOpen();
    const [clearedAt, setClearedAt] = useState(0);
    const shown = count !== undefined && (count.running > 0 || count.unavailable > 0);
    const now = useNow(shown);
    // An uncounted source with nothing else running leaves the total unknown.
    const unknown = shown && count.running === 0;
    const label = unknown ? "Background task count unavailable"
        : `${count?.running ?? 0} background ${count?.running === 1 ? "task" : "tasks"} running`;
    return (
        <>
            {shown ? (
                <button type="button" className="background-tasks-pill" onClick={openBackgroundTasks} title={label} aria-label={label}>
                    <span className="session-spinner" aria-hidden="true" />
                    <span>{unknown ? "?" : count.running}</span>
                    {count.oldestStartedAt === undefined ? null : (
                        <span className="background-tasks-age">{elapsedText(now - count.oldestStartedAt)}</span>
                    )}
                </button>
            ) : null}
            {open ? createPortal(
                <BackgroundTasksSheet send={backgroundCommands} clearedAt={clearedAt}
                    onClear={() => setClearedAt(Date.now())} onClose={closeBackgroundTasks} />,
                document.body,
            ) : null}
        </>
    );
}
