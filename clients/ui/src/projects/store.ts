import { useEffect, useSyncExternalStore } from "react";

import { MAX_PINS } from "../protocol/pins.ts";
import {
    parseProjectList,
    parseProjectRecord,
    type ProjectListCursor,
    projectSummaryFromRecord,
    type ProjectSummary,
} from "../protocol/projects.ts";
import { mergeProjectSummaries } from "./threadRows.ts";

const PAGE = 50;
const MAX_PROJECTS = 1_000;
const RELOAD_DEBOUNCE_MS = 1_000;

export interface ProjectsState {
    readonly status: "idle" | "loading" | "ready" | "error";
    readonly projects: readonly ProjectSummary[];
    readonly total: number;
    readonly nextCursor: ProjectListCursor | null;
    // The cursor after the first page, so collapsing never needs a fetch.
    readonly firstNextCursor: ProjectListCursor | null;
    readonly pagesLoaded: number;
    readonly loadingMore: boolean;
    // Pinned projects read by id when no loaded page holds them. null means the host reported it missing.
    readonly pinnedProjects: ReadonlyMap<string, ProjectSummary | null>;
}

const EMPTY: ProjectsState = {
    status: "idle",
    projects: [],
    total: 0,
    nextCursor: null,
    firstNextCursor: null,
    pagesLoaded: 0,
    loadingMore: false,
    pinnedProjects: new Map(),
};

let state = EMPTY;
let generation = 0;
let reloadTimer: ReturnType<typeof setTimeout> | undefined;
const pinnedLoading = new Set<string>();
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

function bridge() {
    return window.veraDesktop?.projects;
}

async function loadPage(cursor: ProjectListCursor | undefined, append: boolean): Promise<void> {
    const started = generation;
    const projectsBridge = bridge();
    if (projectsBridge === undefined) {
        if (!append) set({ ...state, status: "error" });
        return;
    }
    if (!append) set({ ...state, status: "loading" });
    else set({ ...state, loadingMore: true });
    let next: ProjectsState;
    try {
        const result = await projectsBridge("list", { limit: PAGE, sessions: true, ...(cursor === undefined ? {} : { cursor }) });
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
                    ...state,
                    status: "ready",
                    projects: capped,
                    total: page.total,
                    nextCursor: capped.length >= MAX_PROJECTS ? null : page.next_cursor,
                    firstNextCursor: append ? state.firstNextCursor : page.next_cursor,
                    pagesLoaded: append ? state.pagesLoaded + 1 : 1,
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

// Reloads the same number of pages the person already opened, so a new project shows without losing the list.
export function reloadProjects(): void {
    if (state.status === "loading") return;
    const pages = Math.max(1, state.pagesLoaded);
    generation += 1;
    const started = generation;
    set({ ...state, status: "loading", loadingMore: false });
    void (async () => {
        await loadPage(undefined, false);
        if (started !== generation || state.status !== "ready") return;
        for (let index = 1; index < pages; index += 1) {
            const cursor = state.nextCursor;
            if (cursor === null) return;
            await loadPage(cursor, true);
            if (started !== generation || state.status !== "ready") return;
        }
    })();
}

// One reload per second, however many focus or new-session events arrive.
export function requestProjectsReload(): void {
    if (reloadTimer !== undefined) return;
    reloadTimer = setTimeout(() => {
        reloadTimer = undefined;
        reloadProjects();
    }, RELOAD_DEBOUNCE_MS);
}

export function showMoreProjects(): void {
    if (state.loadingMore || state.nextCursor === null) return;
    void loadPage(state.nextCursor, true);
}

// Drops every page after the first. Pinned summaries read by id stay.
export function collapseProjects(): void {
    if (reloadTimer !== undefined) {
        clearTimeout(reloadTimer);
        reloadTimer = undefined;
    }
    const wasLoading = state.status === "loading";
    generation += 1;
    set({
        ...state,
        status: wasLoading ? (state.projects.length === 0 ? "idle" : "ready") : state.status,
        projects: state.projects.slice(0, PAGE),
        nextCursor: state.firstNextCursor,
        pagesLoaded: Math.min(state.pagesLoaded, 1),
        loadingMore: false,
    });
}

export function resetProjects(): void {
    generation += 1;
    if (reloadTimer !== undefined) {
        clearTimeout(reloadTimer);
        reloadTimer = undefined;
    }
    set({ ...EMPTY, pinnedProjects: state.pinnedProjects });
}

export function canShowMoreProjects(state: ProjectsState): boolean {
    return state.status === "ready" && state.nextCursor !== null && state.projects.length < state.total;
}

function isMissingProjectReason(reason: string): boolean {
    return reason.startsWith("unknown project ");
}

// Reads each pinned id the loaded pages do not hold. One call per id, at most MAX_PINS.
export function ensurePinnedProjects(ids: readonly string[]): void {
    const projectsBridge = bridge();
    if (projectsBridge === undefined || state.status !== "ready") return;
    const loaded = new Set(state.projects.map((project) => project.id));
    for (const id of ids.slice(-MAX_PINS)) {
        if (loaded.has(id) || state.pinnedProjects.has(id) || pinnedLoading.has(id)) continue;
        pinnedLoading.add(id);
        void (async () => {
            try {
                const result = await projectsBridge("get", { id });
                if (!result.ok) {
                    if (isMissingProjectReason(result.reason)) {
                        set({ ...state, pinnedProjects: new Map(state.pinnedProjects).set(id, null) });
                    }
                    return;
                }
                const record = parseProjectRecord(result.value);
                if (record === undefined) return;
                set({ ...state, pinnedProjects: new Map(state.pinnedProjects).set(id, projectSummaryFromRecord(record)) });
            } catch {
                // A failed read stays uncached, so a later reload or focus can try it again.
            } finally {
                pinnedLoading.delete(id);
            }
        })();
    }
}

// Pinned order, preferring a loaded page over the by-id cache. Missing ids are not shown.
export function pinnedProjectList(
    loaded: readonly ProjectSummary[],
    fetched: ReadonlyMap<string, ProjectSummary | null>,
    ids: readonly string[],
): readonly ProjectSummary[] {
    const byId = new Map(loaded.map((project) => [project.id, project]));
    const result: ProjectSummary[] = [];
    for (const id of ids.slice(-MAX_PINS)) {
        const project = byId.get(id) ?? fetched.get(id);
        if (project !== undefined && project !== null) result.push(project);
    }
    return result;
}

export function useProjects(active: boolean): ProjectsState {
    useEffect(() => {
        if (active) loadProjects();
        else resetProjects();
        return () => {
            if (active) resetProjects();
        };
    }, [active]);
    return useSyncExternalStore(subscribe, snapshot, snapshot);
}
