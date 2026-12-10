import { useEffect, useMemo, useRef, useState } from "react";

import { CheckIcon, MoreIcon } from "../components/Icons.tsx";
import { sessionRowMenu } from "../commands/session-row-menu.ts";
import type { ProjectSummary } from "../protocol/projects.ts";
import { relativeTime, type SessionRow } from "../protocol/sessions.ts";
import { usePinnedSessions } from "../state/usePins.ts";
import { useWorkDetails } from "../state/useWorkDetails.ts";
import { useViewEnvironment } from "../views/env.tsx";
import { useWorkbench } from "../workbench/context.tsx";
import { openProjectThread } from "./open.ts";
import { applyThreadResolved, refreshProjectRecord, useProjectRecord } from "./record.ts";
import { groupProjectThreads, projectThread, projectThreads, sessionRowFromWorkRow, threadGroupId, type ProjectThread, type ThreadGroupId } from "./threadRows.ts";
import { markThreadSeen, threadIsUnread, useThreadSeenRevision } from "./threadSeen.ts";

const RELATIVE_TICK_MS = 60_000;

function summaryOf(thread: ProjectThread): string {
    if (thread.report?.summary !== undefined && thread.report.summary !== "") return thread.report.summary;
    switch (threadGroupId(thread)) {
        case "working": return "Working";
        case "waiting": return "Waiting on you";
        case "review": return "Ready for review";
        case "idle": return "Idle";
    }
}

function StateIcon({ group }: { readonly group: ThreadGroupId }) {
    return <span className="thread-state" data-state={group} aria-hidden="true">{
        group === "waiting" ? "!" : group === "review" ? "✓" : ""
    }</span>;
}

export function ThreadsPanel({ project }: { readonly project: ProjectSummary }) {
    const { connection, getWorkRows } = useViewEnvironment();
    const workbench = useWorkbench();
    const { openMenu } = workbench;
    const pins = usePinnedSessions();
    useThreadSeenRevision();
    const record = useProjectRecord(project.id, true);
    const previousThreads = useRef(new Map<string, { readonly status: string; readonly updatedAt: number | undefined }>());
    const [now, setNow] = useState(() => Date.now());
    useEffect(() => {
        const timer = window.setInterval(() => setNow(Date.now()), RELATIVE_TICK_MS);
        return () => window.clearInterval(timer);
    }, []);
    const refs = projectThreads(project);
    const ids = useMemo(() => refs.map((ref) => ref.id), [refs]);
    const details = useWorkDetails(ids, connection.phase === "attached", getWorkRows);
    const rows = useMemo(() => {
        const map = new Map<string, SessionRow>();
        for (const row of connection.sessionRows ?? []) map.set(row.id, row);
        for (const [id, facts] of Object.entries(details)) map.set(id, sessionRowFromWorkRow(id, facts));
        return map;
    }, [connection.sessionRows, details]);
    const threads = useMemo(() => refs.map((ref) => projectThread(ref, rows)), [refs, rows]);
    // A live thread has already reopened on the host. When it leaves a live state, or its status
    // or activity changes, its report may have resolved it, so read the record once. The activity
    // time catches a turn that began and ended between polls.
    useEffect(() => {
        let refresh = false;
        const current = new Set(threads.map((thread) => thread.ref.id));
        for (const id of previousThreads.current.keys()) {
            if (!current.has(id)) previousThreads.current.delete(id);
        }
        for (const thread of threads) {
            const previous = previousThreads.current.get(thread.ref.id);
            const live = thread.status === "working" || thread.status === "waiting";
            if (previous !== undefined) {
                const wasLive = previous.status === "working" || previous.status === "waiting";
                if (live && !wasLive) {
                    applyThreadResolved(project.id, thread.ref.id, false);
                } else if (previous.status !== thread.status || previous.updatedAt !== thread.updatedAt) {
                    refresh = true;
                }
            }
            previousThreads.current.set(thread.ref.id, { status: thread.status, updatedAt: thread.updatedAt });
        }
        if (refresh) refreshProjectRecord(project.id);
    }, [threads, project.id]);
    const groups = useMemo(() => groupProjectThreads(threads)
        .map((group) => ({ ...group, threads: [...group.threads].sort((a, b) => (b.updatedAt ?? 0) - (a.updatedAt ?? 0)) }))
        .filter((group) => group.threads.length > 0), [threads]);
    const open = (thread: ProjectThread): void => {
        markThreadSeen(thread.ref.id, Date.now());
        openProjectThread(workbench, project, thread.ref, { get: (id) => rows.get(id) });
    };
    if (threads.length === 0) return <div className="project-empty">
        <p className="project-empty-title">No threads yet.</p>
        <p className="project-empty-text">Ask the coordinator for some work and it shows up here.</p>
    </div>;
    return <div className="threads-panel">
        <div className="threads-scroll">
            {groups.map((group) => <section key={group.id} className="thread-group" data-thread-group={group.id}>
                <h3 className="thread-group-title">{group.title} <span className="thread-group-count">· {group.threads.length}</span></h3>
                <ul className="thread-list">
                    {group.threads.map((thread) => {
                        const row = rows.get(thread.ref.id);
                        const unread = threadIsUnread(thread.ref.id, project.id, thread.updatedAt);
                        const resolved = record.resolved?.get(thread.ref.id) === true;
                        return <li key={thread.ref.id} className="thread-row" data-thread={thread.ref.id}>
                            <button type="button" className="thread-row-main" onClick={() => open(thread)} title={thread.name}>
                                <StateIcon group={group.id} />
                                <span className="thread-row-copy">
                                    <span className="thread-row-title">{thread.name}{resolved ? (
                                        <span className="thread-resolved-mark" role="img" aria-label="Resolved" title="Resolved"><CheckIcon /></span>
                                    ) : null}</span>
                                    <span className="thread-row-summary">{summaryOf(thread)}</span>
                                </span>
                                <span className="thread-row-age">{thread.updatedAt === undefined ? "" : relativeTime(thread.updatedAt, now)}</span>
                                {unread ? <span className="thread-unread" role="img" aria-label="Unread" /> : null}
                            </button>
                            <button type="button" className="thread-row-more icon-button" aria-label={`Actions for ${thread.name}`}
                                title="Actions" onClick={(event) => {
                                    if (row === undefined) return;
                                    const box = event.currentTarget.getBoundingClientRect();
                                    openMenu(sessionRowMenu(row, pins.includes(row.id), true, row, true, false), { x: box.left, y: box.bottom });
                                }}>
                                <MoreIcon />
                            </button>
                        </li>;
                    })}
                </ul>
            </section>)}
        </div>
    </div>;
}
