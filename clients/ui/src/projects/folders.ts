import { useEffect, useSyncExternalStore } from "react";

import { parseProjectFolders, parseProjectRecord } from "../protocol/projects.ts";

export type ProjectFoldersStatus = "idle" | "loading" | "ready" | "error";

export interface ProjectFoldersState {
    readonly projectId: string | undefined;
    readonly status: ProjectFoldersStatus;
    readonly folders?: readonly string[];
    readonly reason?: string;
}

export type ProjectFolderChange =
    | { readonly ok: true; readonly folders: readonly string[] }
    | { readonly ok: false; readonly reason: string };

// One project is open at a time, so one cached folder list is enough.
let current: ProjectFoldersState = { projectId: undefined, status: "idle" };
let generation = 0;
const listeners = new Set<() => void>();

function publish(next: ProjectFoldersState): void {
    current = next;
    for (const listener of listeners) listener();
}

function subscribe(listener: () => void): () => void {
    listeners.add(listener);
    return () => listeners.delete(listener);
}

function bridge(): NonNullable<Window["veraDesktop"]>["projects"] {
    return window.veraDesktop?.projects;
}

function unavailable(): ProjectFolderChange {
    return { ok: false, reason: "Projects are not available in this window." };
}

function apply(projectId: string, folders: readonly string[]): void {
    generation += 1;
    publish({ projectId, status: "ready", folders });
}

export function loadProjectFolders(projectId: string): void {
    if (current.projectId === projectId && (current.status === "loading" || current.status === "ready")) return;
    const projects = bridge();
    if (projects === undefined) {
        publish({ projectId, status: "error", reason: "Projects are not available in this window." });
        return;
    }
    const started = ++generation;
    publish({ projectId, status: "loading" });
    void projects("get", { id: projectId }).then((reply) => {
        if (started !== generation || current.projectId !== projectId) return;
        if (!reply.ok) {
            publish({ projectId, status: "error", reason: reply.reason });
            return;
        }
        const record = parseProjectRecord(reply.value);
        if (record === undefined) {
            publish({ projectId, status: "error", reason: "The project folders could not be read." });
            return;
        }
        publish({ projectId, status: "ready", folders: record.folders });
    }).catch(() => {
        if (started === generation && current.projectId === projectId) {
            publish({ projectId, status: "error", reason: "The project folders could not be read." });
        }
    });
}

export function useProjectFolders(projectId: string | undefined): ProjectFoldersState {
    useEffect(() => {
        if (projectId !== undefined) loadProjectFolders(projectId);
    }, [projectId]);
    const state = useSyncExternalStore(subscribe, () => current, () => current);
    return projectId !== undefined && state.projectId === projectId ? state : { projectId, status: "loading" };
}

export async function addProjectFolder(projectId: string, folder: string): Promise<ProjectFolderChange> {
    const projects = bridge();
    if (projects === undefined) return unavailable();
    try {
        const reply = await projects("add-folder", { project_id: projectId, folder });
        if (!reply.ok) return { ok: false, reason: reply.reason };
        const parsed = parseProjectFolders(reply.value);
        if (parsed === undefined) return { ok: false, reason: "The folder list could not be read." };
        apply(projectId, parsed.folders);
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
        apply(projectId, parsed.folders);
        return { ok: true, folders: parsed.folders };
    } catch {
        return { ok: false, reason: "The folder could not be removed." };
    }
}
