import { useEffect, useRef, useState } from "react";

import type { WorkRowFacts } from "../protocol/client.ts";
import type { ProjectSummary } from "../protocol/projects.ts";
import { fetchWorkDetails, type GetWorkRows, type WorkDetails } from "../state/useWorkDetails.ts";
import { PROJECT_THREAD_PAGE, projectCoordinator, projectThreads } from "./threadRows.ts";

export const MAX_PROJECT_NAMES = 100;

interface CachedName {
    readonly projectId: string;
    readonly facts: WorkRowFacts;
}

// Session names outside the loaded sidebar rows, oldest evicted past 100.
export class ProjectNameCache {
    private readonly entries = new Map<string, CachedName>();

    remember(projectId: string, id: string, facts: WorkRowFacts): void {
        this.entries.delete(id);
        this.entries.set(id, { projectId, facts });
        while (this.entries.size > MAX_PROJECT_NAMES) {
            const oldest = this.entries.keys().next().value;
            if (oldest === undefined) break;
            this.entries.delete(oldest);
        }
    }

    dropProject(projectId: string): boolean {
        let dropped = false;
        for (const [id, entry] of this.entries) {
            if (entry.projectId !== projectId) continue;
            this.entries.delete(id);
            dropped = true;
        }
        return dropped;
    }

    dropExcept(projectIds: ReadonlySet<string>): boolean {
        let dropped = false;
        for (const [id, entry] of this.entries) {
            if (projectIds.has(entry.projectId)) continue;
            this.entries.delete(id);
            dropped = true;
        }
        return dropped;
    }

    clear(): boolean {
        if (this.entries.size === 0) return false;
        this.entries.clear();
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
    readonly expanded: ReadonlySet<string>;
    readonly threadLimits: ReadonlyMap<string, number>;
    readonly loaded: ReadonlyMap<string, unknown>;
    readonly attached: boolean;
    readonly active: boolean;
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

// Reads names once when a project expands, its thread page grows or projects reload. No polling.
export function useProjectNames(input: ProjectNamesInput): WorkDetails {
    const cache = useRef<ProjectNameCache | undefined>(undefined);
    if (cache.current === undefined) cache.current = new ProjectNameCache();
    const [details, setDetails] = useState<WorkDetails>(() => cache.current!.snapshot());
    const loading = useRef(new Set<string>());
    const wantedProjects = useRef(new Set<string>());
    const lastProjects = useRef(input.projects);
    const alive = useRef(true);
    useEffect(() => () => { alive.current = false; }, []);

    const { projects, expanded, threadLimits, loaded, attached, active, request } = input;
    useEffect(() => {
        const names = cache.current!;
        const wanted = new Set(expanded);
        wantedProjects.current = wanted;
        let changed = false;
        if (!active) changed = names.clear();
        else changed = names.dropExcept(wanted);
        if (changed && alive.current) setDetails(names.snapshot());
        if (!attached || !active) return;

        const refreshAll = lastProjects.current !== projects;
        lastProjects.current = projects;
        for (const project of projects) {
            if (!wanted.has(project.id)) continue;
            const missing = visibleIds(project, threadLimits, loaded)
                .filter((id) => !loading.current.has(id) && (refreshAll || !names.has(id)));
            if (missing.length === 0) continue;
            for (const id of missing) loading.current.add(id);
            void (async () => {
                try {
                    const next = await fetchWorkDetails(missing, request, () => alive.current && wantedProjects.current.has(project.id));
                    if (!alive.current || !wantedProjects.current.has(project.id)) return;
                    for (const [id, facts] of Object.entries(next)) names.remember(project.id, id, facts);
                    setDetails(names.snapshot());
                } catch {
                    // A failed read stays uncached, so the next trigger can try it again.
                } finally {
                    for (const id of missing) loading.current.delete(id);
                }
            })();
        }
    }, [projects, expanded, threadLimits, loaded, attached, active, request]);

    return details;
}
