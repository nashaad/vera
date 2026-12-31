import { useEffect, useSyncExternalStore } from "react";

import {
    parseProjectFolders,
    parseProjectRecord,
    type ProjectRecord,
    type ThreadReportStatus,
} from "../protocol/projects.ts";

export type ProjectRecordStatus = "idle" | "loading" | "ready" | "error";

// One project is open at a time, so one cached record subset is enough. The resolved map holds
// only resolved threads, so it is bounded by the record's session limit.
export interface ProjectThreadReport {
    readonly status: ThreadReportStatus;
}

export interface ProjectRecordState {
    readonly projectId: string | undefined;
    readonly status: ProjectRecordStatus;
    readonly folders?: readonly string[];
    readonly resolved?: ReadonlyMap<string, boolean>;
    readonly reports?: ReadonlyMap<string, ProjectThreadReport>;
    readonly reason?: string;
}

export type ProjectFolderChange =
    | { readonly ok: true; readonly folders: readonly string[] }
    | { readonly ok: false; readonly reason: string };

export type ProjectThreadResolvedChange =
    | { readonly ok: true }
    | { readonly ok: false; readonly reason: string };

let current: ProjectRecordState = { projectId: undefined, status: "idle" };
let requestId = 0;
let inFlight: { readonly projectId: string; readonly id: number } | undefined;
let waiting: string | undefined;
const listeners = new Set<() => void>();
// Watchers hear changes without keeping the record cached.
const watchers = new Set<() => void>();

function publish(next: ProjectRecordState): void {
    current = next;
    for (const listener of listeners) listener();
    for (const watcher of watchers) watcher();
}

// Closing the last view drops what it cached and invalidates reads still in flight.
function release(): void {
    requestId += 1;
    inFlight = undefined;
    waiting = undefined;
    publish({ projectId: undefined, status: "idle" });
}

function subscribe(listener: () => void): () => void {
    listeners.add(listener);
    return () => {
        if (!listeners.delete(listener)) return;
        if (listeners.size === 0) release();
    };
}

function bridge(): NonNullable<Window["veraDesktop"]>["projects"] {
    return window.veraDesktop?.projects;
}

function unavailable(): { readonly ok: false; readonly reason: string } {
    return { ok: false, reason: "Projects are not available in this window." };
}

function resolvedThreads(record: ProjectRecord): ReadonlyMap<string, boolean> {
    const resolved = new Map<string, boolean>();
    for (const session of record.sessions) {
        if (session.role === "thread" && session.resolved === true) resolved.set(session.id, true);
    }
    return resolved;
}

// One report per thread that has written one.
export function threadReportsFromRecord(record: ProjectRecord): ReadonlyMap<string, ProjectThreadReport> {
    const reports = new Map<string, ProjectThreadReport>();
    for (const session of record.sessions) {
        if (session.role !== "thread" || session.status === undefined) continue;
        reports.set(session.id, { status: session.status });
    }
    return reports;
}

function publishRecord(projectId: string, record: ProjectRecord): void {
    if (current.projectId !== projectId) return;
    publish({
        projectId,
        status: "ready",
        folders: record.folders,
        resolved: resolvedThreads(record),
        reports: threadReportsFromRecord(record),
    });
}

function failure(projectId: string, reason: string): void {
    if (current.projectId !== projectId || current.status === "ready") return;
    publish({ projectId, status: "error", reason });
}

function load(projectId: string, force: boolean): void {
    if (!force && current.projectId === projectId && (current.status === "loading" || current.status === "ready")) return;
    if (inFlight !== undefined) {
        if (force || inFlight.projectId !== projectId) waiting = projectId;
        return;
    }
    const projects = bridge();
    if (projects === undefined) {
        publish({ projectId, status: "error", reason: "Projects are not available in this window." });
        return;
    }
    if (current.projectId !== projectId) {
        publish({ projectId, status: "loading" });
    } else if (current.status !== "ready") {
        publish({ ...current, status: "loading", reason: undefined });
    }
    const id = ++requestId;
    inFlight = { projectId, id };
    const finish = (): void => {
        inFlight = undefined;
        const next = waiting;
        waiting = undefined;
        if (next !== undefined) load(next, true);
    };
    void projects("get", { id: projectId }).then((reply) => {
        if (inFlight?.id !== id) return;
        if (!reply.ok) {
            failure(projectId, reply.reason);
        } else {
            const record = parseProjectRecord(reply.value);
            if (record === undefined) failure(projectId, "The project could not be read.");
            else publishRecord(projectId, record);
        }
        finish();
    }).catch(() => {
        if (inFlight?.id !== id) return;
        failure(projectId, "The project could not be read.");
        finish();
    });
}

export function loadProjectRecord(projectId: string, force = false): void {
    load(projectId, force);
}

export function refreshProjectRecord(projectId: string): void {
    load(projectId, true);
}

function patchResolved(state: ProjectRecordState, threadId: string, resolved: boolean): ProjectRecordState {
    const next = new Map(state.resolved ?? []);
    if (resolved) next.set(threadId, true);
    else next.delete(threadId);
    return { ...state, resolved: next };
}

// A turn starting in a thread reopens it on the host. This clears the cached mark at the
// same moment, so the banner and the list row do not wait for the next record read.
export function applyThreadResolved(projectId: string, threadId: string, resolved: boolean): void {
    if (current.projectId !== projectId || current.status !== "ready") return;
    if ((current.resolved?.get(threadId) === true) === resolved) return;
    publish(patchResolved(current, threadId, resolved));
}

export async function setProjectThreadResolved(
    projectId: string,
    threadId: string,
    resolved: boolean,
): Promise<ProjectThreadResolvedChange> {
    const projects = bridge();
    if (projects === undefined) return unavailable();
    try {
        const reply = await projects("set-thread-resolved", { project_id: projectId, session_id: threadId, resolved });
        if (!reply.ok) return { ok: false, reason: reply.reason };
        applyThreadResolved(projectId, threadId, resolved);
        return { ok: true };
    } catch {
        return { ok: false, reason: "The thread could not be updated." };
    }
}

function snapshot(): ProjectRecordState {
    return current;
}

function watch(watcher: () => void): () => void {
    watchers.add(watcher);
    return () => watchers.delete(watcher);
}

// Whatever record a project view is holding. This neither reads one nor keeps it cached.
export function useHeldProjectRecord(): ProjectRecordState {
    return useSyncExternalStore(watch, snapshot, snapshot);
}

// The record as it stands, for readers that translate it into another shape.
export function projectRecordState(): ProjectRecordState {
    return current;
}

export function subscribeProjectRecord(listener: () => void): () => void {
    return subscribe(listener);
}

function useRecordState(projectId: string | undefined): ProjectRecordState {
    const state = useSyncExternalStore(subscribe, snapshot, snapshot);
    if (state.projectId === projectId) return state;
    return { projectId, status: projectId === undefined ? "idle" : "loading" };
}

export interface ProjectThreadResolvedState {
    readonly resolved: boolean;
    readonly known: boolean;
}

// Subscribes without reading the record. The views that show the thread load it, so one
// thread open makes one read rather than one from each place that reads the flag.
export function useProjectThreadResolved(
    projectId: string | undefined,
    threadId: string | undefined,
): ProjectThreadResolvedState {
    const state = useRecordState(projectId);
    return {
        resolved: state.status === "ready" && threadId !== undefined && state.resolved?.get(threadId) === true,
        known: state.status === "ready",
    };
}

// The record without reading it; the caller decides when to load.
export function useProjectRecordState(projectId: string | undefined): ProjectRecordState {
    return useRecordState(projectId);
}

export function useProjectRecord(projectId: string | undefined, refreshOnMount = false): ProjectRecordState {
    useEffect(() => {
        if (projectId !== undefined) load(projectId, refreshOnMount);
    }, [projectId, refreshOnMount]);
    return useRecordState(projectId);
}

export function useProjectFolders(projectId: string | undefined): ProjectRecordState {
    useEffect(() => {
        if (projectId !== undefined) load(projectId, false);
    }, [projectId]);
    return useRecordState(projectId);
}

function applyFolders(projectId: string, folders: readonly string[]): void {
    if (current.projectId !== projectId) {
        publish({ projectId, status: "ready", folders });
        return;
    }
    publish({ ...current, status: "ready", folders, reason: undefined });
}

export async function addProjectFolder(projectId: string, folder: string): Promise<ProjectFolderChange> {
    const projects = bridge();
    if (projects === undefined) return unavailable();
    try {
        const reply = await projects("add-folder", { project_id: projectId, folder });
        if (!reply.ok) return { ok: false, reason: reply.reason };
        const parsed = parseProjectFolders(reply.value);
        if (parsed === undefined) return { ok: false, reason: "The folder list could not be read." };
        applyFolders(projectId, parsed.folders);
        return { ok: true, folders: parsed.folders };
    } catch {
        return { ok: false, reason: "The folder could not be added." };
    }
}

export async function removeProjectFolder(projectId: string, folder: string): Promise<ProjectFolderChange> {
    const projects = bridge();
    if (projects === undefined) return unavailable();
    try {
        const reply = await projects("remove-folder", { project_id: projectId, folder });
        if (!reply.ok) return { ok: false, reason: reply.reason };
        const parsed = parseProjectFolders(reply.value);
        if (parsed === undefined) return { ok: false, reason: "The folder list could not be read." };
        applyFolders(projectId, parsed.folders);
        return { ok: true, folders: parsed.folders };
    } catch {
        return { ok: false, reason: "The folder could not be removed." };
    }
}

// Tests replace the cache between fixtures.
export function resetProjectRecord(): void {
    requestId += 1;
    inFlight = undefined;
    waiting = undefined;
    publish({ projectId: undefined, status: "idle" });
}
