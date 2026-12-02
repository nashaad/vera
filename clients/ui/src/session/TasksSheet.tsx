import { useEffect } from "react";

import { ClockIcon, XIcon } from "../components/Icons.tsx";
import { relativeTime, type SessionRow } from "../protocol/sessions.ts";
import { useRouter } from "../pages/router.tsx";
import { sessionPlace } from "../pages/routes.ts";
import { openSubagents } from "../subagents/open.ts";
import { useViewEnvironment } from "../views/env.tsx";
import { useWorkbench } from "../workbench/context.tsx";
import type { ActiveSession } from "./activeSession.ts";
import { childRows, isRunningRow, unlistedChildTitles } from "./subagents.ts";
import { SessionIconView } from "./SessionIcon.tsx";
import { useStopSubagent } from "./useStopSubagent.ts";

export interface SheetProps {
    readonly session: ActiveSession;
    readonly onClose: () => void;
}

// Escape closes the sheet. The sheet is a dialog over the page, so the page never sees the key.
export function useEscapeClose(onClose: () => void): void {
    useEffect(() => {
        const onKey = (event: KeyboardEvent) => {
            if (event.key === "Escape") onClose();
        };
        window.addEventListener("keydown", onKey);
        return () => window.removeEventListener("keydown", onKey);
    }, [onClose]);
}

export function TasksSheet({ session, onClose }: SheetProps) {
    useEscapeClose(onClose);
    return (
        <div
            className="sheet-scrim"
            onClick={(event) => {
                if (event.target === event.currentTarget) onClose();
            }}
        >
            <div className="sheet tasks-sheet" role="dialog" aria-modal="true" aria-label="Background tasks">
                <div className="sheet-head">
                    <ClockIcon className="tasks-head-icon" />
                    <span className="sheet-title">Background tasks</span>
                    <button type="button" className="sheet-x" onClick={onClose} aria-label="Close">
                        <XIcon />
                    </button>
                </div>
                <div className="sheet-body tasks-body">
                    <section className="tasks-section" aria-labelledby="tasks-subagents-heading">
                        <h3 id="tasks-subagents-heading" className="tasks-heading">Subagents</h3>
                        <SubagentList session={session} onClose={onClose} />
                    </section>
                    <section className="tasks-section" aria-labelledby="tasks-shell-heading">
                        <h3 id="tasks-shell-heading" className="tasks-heading">Shell processes</h3>
                        <p className="view-empty">Use Tasks in the window title bar for shell commands.</p>
                    </section>
                </div>
            </div>
        </div>
    );
}

export function SubagentList({ session, onClose }: SheetProps) {
    const { connection } = useViewEnvironment();
    const { navigate } = useRouter();
    const workbench = useWorkbench();
    const { stopping, failures, stop } = useStopSubagent(session.bridge);
    const rows = connection.sessionRows ?? [];
    const children = childRows(rows, session.agentId);
    const unlisted = unlistedChildTitles(session.watch.background, rows);
    const now = Date.now();

    if (children.length === 0 && unlisted.length === 0) {
        return <p className="view-empty">No subagents in this session.</p>;
    }
    return (
        <ul className="subagent-list">
            {children.map((row) => {
                const running = isRunningRow(row);
                const failure = failures[row.id];
                return (
                    <li key={row.id} className="subagent" data-status={row.status} data-running={running}>
                        <div className="subagent-line">
                            <span className="session-dot" data-running={running} aria-hidden="true" />
                            <SessionIconView sessionId={row.id} subagent className="subagent-list-icon" />
                            <span className="subagent-name" title={row.name}>{row.name}</span>
                            <span className="session-time">{relativeTime(row.updatedAt, now)}</span>
                        </div>
                        <div className="subagent-actions">
                            <button
                                type="button"
                                className="subagent-action"
                                onClick={() => {
                                    openSubagents(workbench, session.agentId, row.id);
                                    onClose();
                                }}
                            >
                                Open
                            </button>
                            <button
                                type="button"
                                className="subagent-action"
                                onClick={() => {
                                    navigate({ kind: "session", agentId: row.id, title: row.name, ...sessionPlace(row.workspace, row.chat) });
                                    onClose();
                                }}
                            >
                                Go to
                            </button>
                            {running ? (
                                <button
                                    type="button"
                                    className="subagent-action"
                                    disabled={stopping.has(row.id)}
                                    onClick={() => void stop(row.id)}
                                >
                                    Stop
                                </button>
                            ) : null}
                        </div>
                        {failure === undefined ? null : <p className="subagent-error" role="alert">{failure}</p>}
                    </li>
                );
            })}
            {unlisted.map((title) => (
                <li key={`untracked-${title}`} className="subagent" data-listed="false" data-running="true">
                    <div className="subagent-line">
                        <span className="session-dot" data-running="true" aria-hidden="true" />
                        <span className="subagent-name" title={title}>{title}</span>
                        <span className="session-time">Running</span>
                    </div>
                </li>
            ))}
        </ul>
    );
}
