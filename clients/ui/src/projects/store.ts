import { useEffect, useSyncExternalStore } from "react";

import { MAX_PINS } from "../protocol/pins.ts";
import {
    parseProjectList,
    parseProjectRecord,
    type ProjectListCursor,
    type ProjectListPage,
    projectSummaryFromRecord,
    type ProjectSummary,
} from "../protocol/projects.ts";
import { mergeProjectSummaries } from "./threadRows.ts";

const PAGE = 50;
export const MAX_PROJECTS = 200;
export const PROJECT_RELOAD_DEBOUNCE_MS = 1_000;
export const PROJECT_FOCUS_RELOAD_MS = 30_000;
// A host event names the project that gained a session, so it needs only enough delay to fold a burst of starts into one reload.
export const PROJECT_EVENT_RELOAD_MS = 50;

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
let eventReloadTimer: ReturnType<typeof setTimeout> | undefined;
let lastFocusReload = 0;
let reloadInFlight = false;
let reloadRequested = false;
let reloadAfterCollapse = false;
let wantedPins = new Set<string>();
const pinnedLoading = new Set<string>();
// A refresh that arrives during a read of the same id; the read that lands first may predate the change.
const pinnedRefreshQueued = new Set<string>();
const listeners = new Set<() => void>();

// Keyed by session id because the session poll can list the row after the event opens its tab. Bounded because
// events are the only writer and the map outlives the project views that read it.
const eventTitles = new Map<string, string>();
const MAX_EVENT_TITLES = 100;

export function rememberEventThreadTitle(sessionId: string, title: string): void {
    if (!eventTitles.has(sessionId) && eventTitles.size >= MAX_EVENT_TITLES) {
        const oldest = eventTitles.keys().next().value;
        if (oldest !== undefined) eventTitles.delete(oldest);
    }
    eventTitles.set(sessionId, title);
}

export function eventThreadTitles(): ReadonlyMap<string, string> {
    return eventTitles;
}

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

async function readPage(cursor: ProjectListCursor | undefined): Promise<{ readonly page?: ProjectListPage; readonly reason?: string }> {
    const projectsBridge = bridge();
    if (projectsBridge === undefined) return { reason: "project requests are not available" };
    try {
        const result = await projectsBridge("list", { limit: PAGE, sessions: true, ...(cursor === undefined ? {} : { cursor }) });
        if (!result.ok) return { reason: result.reason };
        const page = parseProjectList(result.value);
        return page === undefined ? { reason: "the host returned an invalid project list" } : { page };
    } catch (error) {
        return { reason: error instanceof Error && error.message !== "" ? error.message : "the project list failed" };
    }
}

async function loadPage(cursor: ProjectListCursor | undefined, append: boolean): Promise<void> {
    const started = generation;
    const projectsBridge = bridge();
    if (projectsBridge === undefined) {
        if (append) set({ ...state, loadingMore: false });
        else set({ ...state, status: state.projects.length === 0 ? "error" : "ready" });
        return;
    }
    if (append) {
        if (reloadInFlight) return;
        set({ ...state, loadingMore: true });
    } else if (state.projects.length === 0) {
        set({ ...state, status: "loading" });
    }
    let next: ProjectsState;
    try {
        const result = await projectsBridge("list", { limit: PAGE, sessions: true, ...(cursor === undefined ? {} : { cursor }) });
        if (started !== generation) return;
        if (!result.ok) {
            next = append
                ? { ...state, loadingMore: false }
                : { ...state, status: state.projects.length === 0 ? "error" : "ready" };
        } else {
            const page = parseProjectList(result.value);
            if (page === undefined) {
                next = append
                    ? { ...state, loadingMore: false }
                    : { ...state, status: state.projects.length === 0 ? "error" : "ready" };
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
        next = append
            ? { ...state, loadingMore: false }
            : { ...state, status: state.projects.length === 0 ? "error" : "ready" };
    }
    if (started !== generation) return;
    set(next);
    runPendingReload();
}

export function loadProjects(): void {
    if (state.status === "ready" || state.status === "loading") return;
    void loadPage(undefined, false);
}

// Reloads the same number of pages the person already opened, so a new project shows without losing the list.
export function reloadProjects(): void {
    if (reloadInFlight || state.status === "loading") {
        reloadRequested = true;
        return;
    }
    const pages = Math.max(1, state.pagesLoaded + (state.loadingMore ? 1 : 0));
    const hadProjects = state.projects.length > 0;
    const retriedPins = withoutMissingPinned(state.pinnedProjects);
    const started = ++generation;
    reloadInFlight = true;
    set({
        ...state,
        ...(hadProjects ? {} : { status: "loading" as const }),
        loadingMore: false,
        ...(retriedPins === state.pinnedProjects ? {} : { pinnedProjects: retriedPins }),
    });
    void (async () => {
        const projects: ProjectSummary[] = [];
        let first: ProjectListPage | undefined;
        let lastCursor: ProjectListCursor | null = null;
        let cursor: ProjectListCursor | undefined;
        let fetched = 0;
        let failure: string | undefined;
        for (let index = 0; index < pages; index += 1) {
            const result = await readPage(cursor);
            if (started !== generation) return;
            if (result.page === undefined) {
                failure = result.reason;
                break;
            }
            if (first === undefined) first = result.page;
            for (const project of result.page.projects) {
                if (!projects.some((candidate) => candidate.id === project.id)) projects.push(project);
            }
            fetched += 1;
            lastCursor = result.page.next_cursor;
            cursor = result.page.next_cursor ?? undefined;
            if (cursor === undefined || projects.length >= MAX_PROJECTS) break;
        }
        if (started !== generation) return;
        reloadInFlight = false;
        if (failure !== undefined || first === undefined) {
            set({ ...state, status: state.projects.length === 0 ? "error" : "ready", loadingMore: false });
            runPendingReload();
            return;
        }
        const capped = projects.slice(0, MAX_PROJECTS);
        set({
            ...state,
            status: "ready",
            projects: capped,
            total: first.total,
            nextCursor: capped.length >= MAX_PROJECTS ? null : lastCursor,
            firstNextCursor: first.next_cursor,
            pagesLoaded: fetched,
            loadingMore: false,
        });
        runPendingReload();
    })();
}

function runPendingReload(): void {
    if (!reloadRequested || reloadInFlight || reloadAfterCollapse) return;
    reloadRequested = false;
    reloadProjects();
}

// One reload per second for new sessions, however many events arrive.
export function requestProjectsReload(): void {
    if (reloadTimer !== undefined) return;
    reloadTimer = setTimeout(() => {
        reloadTimer = undefined;
        reloadProjects();
    }, PROJECT_RELOAD_DEBOUNCE_MS);
}

// A host event about a project. It skips the one-second debounce the session poll uses.
export function requestProjectSessionReload(): void {
    if (eventReloadTimer !== undefined) return;
    eventReloadTimer = setTimeout(() => {
        eventReloadTimer = undefined;
        if (reloadTimer !== undefined) {
            clearTimeout(reloadTimer);
            reloadTimer = undefined;
        }
        reloadProjects();
    }, PROJECT_EVENT_RELOAD_MS);
}

// Focus also returns from an embedded page, so a focus reload is allowed only once every 30 seconds.
export function requestFocusProjectsReload(now = Date.now()): void {
    if (now - lastFocusReload < PROJECT_FOCUS_RELOAD_MS) return;
    lastFocusReload = now;
    requestProjectsReload();
}

export function showMoreProjects(): void {
    if (reloadInFlight || state.loadingMore || state.nextCursor === null) return;
    void loadPage(state.nextCursor, true);
}

// Drops every page after the first. Pinned summaries read by id stay.
export function collapseProjects(): void {
    if (reloadTimer !== undefined) {
        clearTimeout(reloadTimer);
        reloadTimer = undefined;
        reloadAfterCollapse = true;
    }
    if (eventReloadTimer !== undefined) {
        clearTimeout(eventReloadTimer);
        eventReloadTimer = undefined;
        reloadAfterCollapse = true;
    }
    if (reloadInFlight || reloadRequested) {
        reloadInFlight = false;
        reloadRequested = false;
        reloadAfterCollapse = true;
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

// A collapse that cancelled a reload reloads once the Projects group opens again.
export function reloadProjectsOnExpand(): void {
    if (!reloadAfterCollapse) return;
    reloadAfterCollapse = false;
    reloadRequested = false;
    reloadProjects();
}

export function resetProjects(): void {
    generation += 1;
    if (reloadTimer !== undefined) {
        clearTimeout(reloadTimer);
        reloadTimer = undefined;
    }
    if (eventReloadTimer !== undefined) {
        clearTimeout(eventReloadTimer);
        eventReloadTimer = undefined;
    }
    reloadInFlight = false;
    reloadRequested = false;
    reloadAfterCollapse = false;
    lastFocusReload = 0;
    wantedPins = new Set();
    pinnedLoading.clear();
    pinnedRefreshQueued.clear();
    eventTitles.clear();
    set({ ...EMPTY, pinnedProjects: state.pinnedProjects });
}

export function canShowMoreProjects(state: ProjectsState): boolean {
    return state.status === "ready" && state.nextCursor !== null && state.projects.length < state.total;
}

// True when the loaded rows reached the 200 project cap and the host reports more.
export function projectListCapped(state: ProjectsState): boolean {
    return state.projects.length >= MAX_PROJECTS && state.total > state.projects.length;
}

function isMissingProjectReason(reason: string): boolean {
    return reason.startsWith("unknown project ");
}

function withoutMissingPinned(pinnedProjects: ReadonlyMap<string, ProjectSummary | null>): ReadonlyMap<string, ProjectSummary | null> {
    if (![...pinnedProjects.values()].some((project) => project === null)) return pinnedProjects;
    const next = new Map(pinnedProjects);
    for (const [id, project] of next) {
        if (project === null) next.delete(id);
    }
    return next;
}

function readPinnedProject(id: string): void {
    const projectsBridge = bridge();
    if (projectsBridge === undefined) return;
    if (pinnedLoading.has(id)) {
        pinnedRefreshQueued.add(id);
        return;
    }
    pinnedLoading.add(id);
    void (async () => {
        try {
            const result = await projectsBridge("get", { id });
            if (!wantedPins.has(id)) return;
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
            if (pinnedRefreshQueued.delete(id) && wantedPins.has(id)) readPinnedProject(id);
        }
    })();
}

// Reads each pinned id the loaded pages do not hold. One call per id, at most MAX_PINS.
export function ensurePinnedProjects(ids: readonly string[]): void {
    const keep = new Set(ids.slice(-MAX_PINS));
    wantedPins = keep;
    let nextPinned: Map<string, ProjectSummary | null> | undefined;
    for (const id of state.pinnedProjects.keys()) {
        if (keep.has(id)) continue;
        nextPinned ??= new Map(state.pinnedProjects);
        nextPinned.delete(id);
    }
    if (nextPinned !== undefined) set({ ...state, pinnedProjects: nextPinned });
    if (bridge() === undefined || state.status !== "ready") return;
    const loaded = new Set(state.projects.map((project) => project.id));
    for (const id of keep) {
        if (loaded.has(id) || state.pinnedProjects.has(id) || pinnedLoading.has(id)) continue;
        readPinnedProject(id);
    }
}

// Re-reads a pinned summary the loaded pages do not hold after the host names it in a session event.
export function refreshPinnedProject(id: string): void {
    if (bridge() === undefined || state.status !== "ready") return;
    if (!wantedPins.has(id) || (!state.pinnedProjects.has(id) && !pinnedLoading.has(id))) return;
    if (state.projects.some((project) => project.id === id)) return;
    readPinnedProject(id);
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

// Every project summary the sidebar holds now, loaded pages first, then pinned ones read by id.
export function knownProjects(): readonly ProjectSummary[] {
    const pinned = [...state.pinnedProjects.values()].filter((project): project is ProjectSummary => project !== null);
    return [...state.projects, ...pinned];
}

// What the window has loaded so far, with no load or reset of its own.
export function useLoadedProjects(): ProjectsState {
    return useSyncExternalStore(subscribe, snapshot, snapshot);
}

// Owns the project list for the window: the sidebar, the center tabs policy and the project view all
// read it, so hiding the sidebar must not drop it. Loads while the window is attached; resets when
// the connection leaves or the window closes.
export function useWindowProjects(active: boolean): ProjectsState {
    useEffect(() => {
        if (active) loadProjects();
        else resetProjects();
        return () => resetProjects();
    }, [active]);
    return useSyncExternalStore(subscribe, snapshot, snapshot);
}
