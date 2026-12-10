import { useEffect, useMemo } from "react";

import {
    loadProjectRecord,
    projectRecordState,
    refreshProjectRecord,
    subscribeProjectRecord,
    threadReportsFromRecord,
    useProjectRecordState,
    type ProjectThreadReport,
    type ProjectRecordState,
} from "./record.ts";

export { threadReportsFromRecord, type ProjectThreadReport };

export interface ThreadReportsState {
    readonly projectId: string | undefined;
    readonly reports: ReadonlyMap<string, ProjectThreadReport>;
}

const NO_REPORTS: ReadonlyMap<string, ProjectThreadReport> = new Map();

// The project record's report map, read through the same cache the rest of the project view uses.
// A view asks for one read per change in a thread's row, never one per chip on screen.
export function useProjectThreadReports(
    projectId: string | undefined,
    revision = "",
): (threadId: string) => ProjectThreadReport | undefined {
    useEffect(() => {
        if (projectId === undefined) return;
        if (revision === "") loadProjectRecord(projectId);
        else refreshProjectRecord(projectId);
    }, [projectId, revision]);
    const state = useProjectRecordState(projectId);
    return useMemo(() => {
        const reports = state.projectId === projectId ? state.reports : undefined;
        return (threadId: string) => reports?.get(threadId);
    }, [state, projectId]);
}

export function loadProjectThreadReports(projectId: string): void {
    refreshProjectRecord(projectId);
}

export function subscribeThreadReports(listener: () => void): () => void {
    return subscribeProjectRecord(listener);
}

let snapshotCache: { readonly state: ProjectRecordState; readonly snapshot: ThreadReportsState } | undefined;

// One object per record state, because useSyncExternalStore compares snapshots by identity.
export function threadReportsSnapshot(): ThreadReportsState {
    const state = projectRecordState();
    if (snapshotCache?.state !== state) {
        snapshotCache = { state, snapshot: { projectId: state.projectId, reports: state.reports ?? NO_REPORTS } };
    }
    return snapshotCache.snapshot;
}
