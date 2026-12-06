import { useEffect, useSyncExternalStore } from "react";

import { parseProjectList, type ProjectListCursor, type ProjectSummary } from "../protocol/projects.ts";
import { mergeProjectSummaries } from "./threadRows.ts";

const PAGE = 50;
const MAX_PROJECTS = 1_000;

export interface ProjectsState {
    readonly status: "idle" | "loading" | "ready" | "error";
    readonly projects: readonly ProjectSummary[];
    readonly total: number;
    readonly nextCursor: ProjectListCursor | null;
    readonly loadingMore: boolean;
}

const EMPTY: ProjectsState = { status: "idle", projects: [], total: 0, nextCursor: null, loadingMore: false };
let state = EMPTY;
let generation = 0;
const listeners = new Set<() => void>();

function set(next: ProjectsState): void {
    state = next;
    for (const listener of listeners) listener();
}

function subscribe(listener: () => void): () => void {
    listeners.add(listener);
    return () => listeners.delete(listener);
}

function snapshot(): ProjectsState {
    return state;
}

async function loadPage(cursor: ProjectListCursor | undefined, append: boolean): Promise<void> {
    const started = generation;
    const bridge = window.veraDesktop?.projects;
    if (bridge === undefined) {
        if (!append) set({ ...state, status: "error" });
        return;
    }
    if (!append) set({ ...state, status: "loading" });
    else set({ ...state, loadingMore: true });
    let next: ProjectsState;
    try {
        const result = await bridge("list", { limit: PAGE, sessions: true, ...(cursor === undefined ? {} : { cursor }) });
        if (started !== generation) return;
        if (!result.ok) {
            next = append ? { ...state, loadingMore: false } : { ...state, status: "error" };
        } else {
            const page = parseProjectList(result.value);
            if (page === undefined) {
                next = append ? { ...state, loadingMore: false } : { ...state, status: "error" };
            } else {
                const projects = append ? mergeProjectSummaries(state.projects, page.projects) : page.projects;
                const capped = projects.slice(0, MAX_PROJECTS);
                next = {
                    status: "ready",
                    projects: capped,
                    total: page.total,
                    nextCursor: capped.length >= MAX_PROJECTS ? null : page.next_cursor,
                    loadingMore: false,
                };
            }
        }
    } catch {
        if (started !== generation) return;
        next = append ? { ...state, loadingMore: false } : { ...state, status: "error" };
    }
    if (started === generation) set(next);
}

export function loadProjects(): void {
    if (state.status === "ready" || state.status === "loading") return;
    void loadPage(undefined, false);
}

export function reloadProjects(): void {
    generation += 1;
    set(EMPTY);
    loadProjects();
}

export function showMoreProjects(): void {
    if (state.loadingMore || state.nextCursor === null) return;
    void loadPage(state.nextCursor, true);
}

export function resetProjects(): void {
    generation += 1;
    set(EMPTY);
}

export function canShowMoreProjects(state: ProjectsState): boolean {
    return state.status === "ready" && state.nextCursor !== null && state.projects.length < state.total;
}

export function useProjects(active: boolean): ProjectsState {
    useEffect(() => {
        if (active) loadProjects();
        else resetProjects();
    }, [active]);
    return useSyncExternalStore(subscribe, snapshot, snapshot);
}
