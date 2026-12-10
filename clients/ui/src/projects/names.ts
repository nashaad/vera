import { useEffect, useMemo, useRef, useState } from "react";

import type { WorkRowFacts } from "../protocol/client.ts";
import type { ProjectSummary } from "../protocol/projects.ts";
import type { SessionRow } from "../protocol/sessions.ts";
import { fetchWorkDetails, type GetWorkRows, type WorkDetails } from "../state/useWorkDetails.ts";
import type { ProjectView } from "./selection.ts";
import { PROJECT_THREAD_PAGE, projectCoordinator, projectThreads, sessionRowFromWorkRow, threadTitleLookup } from "./threadRows.ts";

interface CachedName {
    readonly projectId: string;
    readonly facts: WorkRowFacts;
}

// Names read for expanded projects. It holds only ids on screen; release follows the visible set.
export class ProjectNameCache {
    private readonly entries = new Map<string, CachedName>();
    // Ids asked for in this expansion that the host did not return. Cleared by retain or a new list.
    private readonly attempted = new Map<string, string>();

    remember(projectId: string, id: string, facts: WorkRowFacts): void {
        this.entries.set(id, { projectId, facts });
        this.attempted.delete(id);
    }

    // True when this id still needs its one read in the current expansion.
    claim(projectId: string, id: string): boolean {
        if (this.entries.has(id) || this.attempted.has(id)) return false;
        this.attempted.set(id, projectId);
        return true;
    }

    // Retrying unresolved ids is allowed when the project list changes.
    retryUnresolved(): boolean {
        if (this.attempted.size === 0) return false;
        this.attempted.clear();
        return true;
    }

    // Drops names and attempts for anything no longer visible, including collapsed projects.
    retain(visible: ReadonlySet<string>): boolean {
        let dropped = false;
        for (const id of this.entries.keys()) {
            if (visible.has(id)) continue;
            this.entries.delete(id);
            dropped = true;
        }
        for (const id of this.attempted.keys()) {
            if (visible.has(id)) continue;
            this.attempted.delete(id);
            dropped = true;
        }
        return dropped;
    }

    clear(): boolean {
        if (this.entries.size === 0 && this.attempted.size === 0) return false;
        this.entries.clear();
        this.attempted.clear();
        return true;
    }

    has(id: string): boolean {
        return this.entries.has(id);
    }

    snapshot(): WorkDetails {
        const details: Record<string, WorkRowFacts> = Object.create(null);
        for (const [id, entry] of this.entries) details[id] = entry.facts;
        return details;
    }

    get size(): number {
        return this.entries.size;
    }
}

export interface ProjectNamesInput {
    readonly projects: readonly ProjectSummary[];
    // Expanded projects that are on screen, including pinned projects while the Projects group is closed.
    readonly expanded: ReadonlySet<string>;
    readonly threadLimits: ReadonlyMap<string, number>;
    readonly loaded: ReadonlyMap<string, unknown>;
    readonly attached: boolean;
    readonly request: GetWorkRows;
}

function visibleIds(
    project: ProjectSummary,
    threadLimits: ReadonlyMap<string, number>,
    loaded: ReadonlyMap<string, unknown>,
): readonly string[] {
    const ids = new Set<string>();
    const coordinator = projectCoordinator(project);
    if (coordinator !== undefined && !loaded.has(coordinator.id)) ids.add(coordinator.id);
    const limit = threadLimits.get(project.id) ?? PROJECT_THREAD_PAGE;
    for (const thread of projectThreads(project).slice(0, limit)) {
        if (!loaded.has(thread.id)) ids.add(thread.id);
    }
    return [...ids];
}

// Reads names once when a project expands, its thread page grows or the project list changes. No polling.
export function useProjectNames(input: ProjectNamesInput): WorkDetails {
    const cache = useRef<ProjectNameCache | undefined>(undefined);
    if (cache.current === undefined) cache.current = new ProjectNameCache();
    const [details, setDetails] = useState<WorkDetails>(() => cache.current!.snapshot());
    const loading = useRef(new Set<string>());
    const wantedProjects = useRef(new Set<string>());
    const onScreen = useRef(new Set<string>());
    const lastProjects = useRef(input.projects);
    const alive = useRef(true);
    useEffect(() => () => { alive.current = false; }, []);

    const { projects, expanded, threadLimits, loaded, attached, request } = input;
    useEffect(() => {
        const names = cache.current!;
        const wanted = new Set(expanded);
        wantedProjects.current = wanted;
        const visible = new Set<string>();
        for (const project of projects) {
            if (!wanted.has(project.id)) continue;
            for (const id of visibleIds(project, threadLimits, loaded)) visible.add(id);
        }
        onScreen.current = visible;
        if (names.retain(visible) && alive.current) setDetails(names.snapshot());
        if (!attached) return;

        if (lastProjects.current !== projects) {
            lastProjects.current = projects;
            names.retryUnresolved();
        }
        for (const project of projects) {
            if (!wanted.has(project.id)) continue;
            const missing = visibleIds(project, threadLimits, loaded)
                .filter((id) => !loading.current.has(id) && names.claim(project.id, id));
            if (missing.length === 0) continue;
            for (const id of missing) loading.current.add(id);
            void (async () => {
                try {
                    const next = await fetchWorkDetails(missing, request, () => alive.current && wantedProjects.current.has(project.id));
                    if (!alive.current || !wantedProjects.current.has(project.id)) return;
                    let changed = false;
                    for (const [id, facts] of Object.entries(next)) {
                        if (!onScreen.current.has(id)) continue;
                        names.remember(project.id, id, facts);
                        changed = true;
                    }
                    if (changed) setDetails(names.snapshot());
                } catch {
                    // The attempted id stays unresolved until the project is expanded again or the list changes.
                } finally {
                    for (const id of missing) loading.current.delete(id);
                }
            })();
        }
    }, [projects, expanded, threadLimits, loaded, attached, request]);

    return details;
}

const NO_DETAILS: WorkDetails = {};

export interface OpenThreadInfoInput {
    readonly view: ProjectView | undefined;
    readonly coordinatorId: string;
    readonly rows: readonly SessionRow[] | undefined;
    readonly attached: boolean;
    readonly request: GetWorkRows;
}

export interface OpenThreadInfo {
    readonly title: (threadId: string) => string | undefined;
    readonly row: (threadId: string) => SessionRow | undefined;
}

// Rows for the open coordinator's threads. The loaded rows cover most of them; the rest are read
// once per project so a chip can show a title and state from a page the sidebar has not loaded.
export function useOpenThreadInfo(input: OpenThreadInfoInput): OpenThreadInfo {
    const { view, coordinatorId, rows, attached, request } = input;
    const missing = useMemo(() => {
        if (view === undefined || view.coordinatorId !== coordinatorId) return [];
        const name = new Map((rows ?? []).map((row) => [row.id, row.name] as const));
        return projectThreads(view.project)
            .map((thread) => thread.id)
            .filter((id) => {
                const loaded = name.get(id);
                return loaded === undefined || loaded === "";
            });
    }, [view, coordinatorId, rows]);
    const idsKey = JSON.stringify(missing);
    const [details, setDetails] = useState<WorkDetails>(NO_DETAILS);
    useEffect(() => {
        if (!attached || idsKey === "[]") {
            setDetails((current) => Object.keys(current).length === 0 ? current : NO_DETAILS);
            return;
        }
        const requested = JSON.parse(idsKey) as string[];
        let active = true;
        const controller = new AbortController();
        void (async () => {
            try {
                const next = await fetchWorkDetails(requested, request, () => active, controller.signal);
                if (active) setDetails(next);
            } catch {
                if (active) setDetails(NO_DETAILS);
            }
        })();
        return () => {
            active = false;
            controller.abort();
        };
    }, [idsKey, attached, request]);
    const title = useMemo(() => threadTitleLookup(rows ?? [], details), [rows, details]);
    const row = useMemo(() => {
        const map = new Map((rows ?? []).map((entry) => [entry.id, entry] as const));
        for (const [id, facts] of Object.entries(details)) {
            if (map.has(id)) continue;
            map.set(id, sessionRowFromWorkRow(id, facts));
        }
        return (threadId: string) => map.get(threadId);
    }, [rows, details]);
    return useMemo(() => ({ title, row }), [title, row]);
}
