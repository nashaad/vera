import { useEffect, useMemo, useRef } from "react";

import { sessionRowMenu } from "../commands/session-row-menu.ts";
import type { ProjectSummary } from "../protocol/projects.ts";
import type { SessionRow } from "../protocol/sessions.ts";
import { usePinnedSessions } from "../state/usePins.ts";
import { useWorkDetails } from "../state/useWorkDetails.ts";
import { useViewEnvironment } from "../views/env.tsx";
import { useWorkbench } from "../workbench/context.tsx";
import { openProjectThread } from "./open.ts";
import { applyThreadResolved, refreshProjectRecord, useProjectRecord } from "./record.ts";
import type { ProjectPanelThreadGroup } from "./panel-protocol.ts";
import { groupProjectThreads, projectThread, projectThreads, sessionRowFromWorkRow, threadGroupId, type ProjectThread } from "./threadRows.ts";
import { markThreadSeen, threadIsUnread, useThreadSeenRevision } from "./threadSeen.ts";

export interface ThreadsPanelActions {
    openThread(threadId: string): void;
    // The anchor arrives in the panel's own page coordinates.
    threadMenu(threadId: string, anchor: { readonly x: number; readonly y: number }): void;
}

export interface ThreadsPanelModel {
    readonly groups: readonly ProjectPanelThreadGroup[];
    readonly actions: ThreadsPanelActions;
}

function summaryOf(thread: ProjectThread): string {
    if (thread.report?.summary !== undefined && thread.report.summary !== "") return thread.report.summary;
    switch (threadGroupId(thread)) {
        case "working": return "Working";
        case "waiting": return "Waiting on you";
        case "review": return "Ready for review";
        case "idle": return "Idle";
    }
}

// Turns the main renderer's work list into the rows the panel renders. Both the in-window panel and the
// snapshot producer use this, so neither keeps a second copy of the thread grouping.
export function useThreadsPanel(project: ProjectSummary): ThreadsPanelModel {
    const { connection, getWorkRows } = useViewEnvironment();
    const workbench = useWorkbench();
    const { openMenu } = workbench;
    const pins = usePinnedSessions();
    useThreadSeenRevision();
    const record = useProjectRecord(project.id, true);
    const previousThreads = useRef(new Map<string, { readonly status: string; readonly updatedAt: number | undefined }>());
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
    const groups = useMemo<ProjectPanelThreadGroup[]>(() => groupProjectThreads(threads)
        .map((group) => ({
            id: group.id,
            title: group.title,
            threads: [...group.threads]
                .sort((a, b) => (b.updatedAt ?? 0) - (a.updatedAt ?? 0))
                .map((thread) => ({
                    id: thread.ref.id,
                    name: thread.name,
                    summary: summaryOf(thread),
                    group: group.id,
                    ...(thread.updatedAt === undefined ? {} : { updatedAt: thread.updatedAt }),
                    unread: threadIsUnread(thread.ref.id, project.id, thread.updatedAt),
                    resolved: record.resolved?.get(thread.ref.id) === true,
                })),
        }))
        .filter((group) => group.threads.length > 0), [threads, project.id, record.resolved]);
    const openThread = (threadId: string): void => {
        const thread = threads.find((entry) => entry.ref.id === threadId);
        if (thread === undefined) return;
        markThreadSeen(thread.ref.id, Date.now());
        openProjectThread(workbench, project, thread.ref, { get: (id) => rows.get(id) });
    };
    const threadMenu = (threadId: string, anchor: { readonly x: number; readonly y: number }): void => {
        const row = rows.get(threadId);
        if (row === undefined) return;
        openMenu(sessionRowMenu(row, pins.includes(row.id), true, row, true, false, false), anchor);
    };
    return { groups, actions: { openThread, threadMenu } };
}
