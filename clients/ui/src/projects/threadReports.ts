import { useCallback, useEffect, useMemo, useSyncExternalStore } from "react";

import { parseProjectRecord, type ProjectRecord, type ThreadReportStatus } from "../protocol/projects.ts";

export interface ProjectThreadReport {
    readonly status: ThreadReportStatus;
}

export interface ThreadReportsState {
    readonly projectId: string | undefined;
    readonly reports: ReadonlyMap<string, ProjectThreadReport>;
}

const EMPTY: ThreadReportsState = { projectId: undefined, reports: new Map() };
let state = EMPTY;
let generation = 0;
let loading: string | undefined;
let pending: string | undefined;
const listeners = new Set<() => void>();

function publish(next: ThreadReportsState): void {
    state = next;
    for (const listener of listeners) listener();
}

// Closing the last view drops what it cached and invalidates reads still in flight.
function release(): void {
    generation += 1;
    loading = undefined;
    pending = undefined;
    state = EMPTY;
}

export function subscribeThreadReports(listener: () => void): () => void {
    listeners.add(listener);
    return () => {
        if (!listeners.delete(listener)) return;
        if (listeners.size === 0) release();
    };
}

export function threadReportsSnapshot(): ThreadReportsState {
    return state;
}

function bridge(): NonNullable<Window["veraDesktop"]>["projects"] {
    return window.veraDesktop?.projects;
}

// The reports a record holds, one per thread that has written one.
export function threadReportsFromRecord(record: ProjectRecord): ReadonlyMap<string, ProjectThreadReport> {
    const reports = new Map<string, ProjectThreadReport>();
    for (const session of record.sessions) {
        if (session.role !== "thread" || session.status === undefined) continue;
        reports.set(session.id, { status: session.status });
    }
    return reports;
}

// Reads the open project's thread reports through its existing `get` request. One read per project at a
// time; a read that lands after the project changed is dropped, and a change during a read queues one more.
export function loadProjectThreadReports(projectId: string): void {
    if (loading === projectId) {
        pending = projectId;
        return;
    }
    const projects = bridge();
    if (projects === undefined) return;
    const started = ++generation;
    loading = projectId;
    if (pending !== projectId) pending = undefined;
    void projects("get", { id: projectId }).then((reply) => {
        if (started !== generation) return;
        loading = undefined;
        if (reply.ok) {
            const record = parseProjectRecord(reply.value);
            if (record !== undefined) publish({ projectId, reports: threadReportsFromRecord(record) });
        }
        if (pending === projectId) {
            pending = undefined;
            loadProjectThreadReports(projectId);
        }
    }).catch(() => {
        if (started !== generation) return;
        loading = undefined;
        if (pending === projectId) pending = undefined;
    });
}

// A lookup for the open project's thread reports. `revision` changes when a thread session's state does,
// so one transcript holds one read per change rather than one per chip.
export function useProjectThreadReports(
    projectId: string | undefined,
    revision = "",
): (threadId: string) => ProjectThreadReport | undefined {
    useEffect(() => {
        if (projectId !== undefined) loadProjectThreadReports(projectId);
    }, [projectId, revision]);
    // A conversation with no project takes no cache, so it cannot keep the last view's cache alive.
    const subscribe = useCallback((listener: () => void) => (
        projectId === undefined ? () => {} : subscribeThreadReports(listener)
    ), [projectId]);
    const current = useSyncExternalStore(subscribe, threadReportsSnapshot, threadReportsSnapshot);
    return useMemo(() => {
        const reports = current.projectId === projectId ? current.reports : undefined;
        return (threadId: string) => reports?.get(threadId);
    }, [current, projectId]);
}
