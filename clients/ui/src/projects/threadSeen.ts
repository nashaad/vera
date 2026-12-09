import { useSyncExternalStore } from "react";

import type { ProjectSummary } from "../protocol/projects.ts";

const STORAGE_KEY = "vera.project-threads.seen.v2";
const MAX_SEEN = 1_000;

interface Seen {
    readonly threads: Readonly<Record<string, number>>;
    readonly projects: Readonly<Record<string, number>>;
}

function readMap(value: unknown): Record<string, number> {
    if (typeof value !== "object" || value === null || Array.isArray(value)) return {};
    const map: Record<string, number> = {};
    for (const [id, at] of Object.entries(value)) {
        if (typeof at === "number" && Number.isFinite(at)) map[id] = at;
    }
    return map;
}

function load(): Seen {
    try {
        const raw = globalThis.localStorage?.getItem(STORAGE_KEY);
        if (raw === null || raw === undefined) return { threads: {}, projects: {} };
        const parsed: unknown = JSON.parse(raw);
        if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
            return { threads: {}, projects: {} };
        }
        const record = parsed as Record<string, unknown>;
        return { threads: readMap(record.threads), projects: readMap(record.projects) };
    } catch {
        return { threads: {}, projects: {} };
    }
}

let seen = load();
let revision = 0;
const listeners = new Set<() => void>();

function changed(): void {
    revision += 1;
    for (const listener of listeners) listener();
}

function recent(map: Readonly<Record<string, number>>): Record<string, number> {
    return Object.fromEntries(Object.entries(map).sort((a, b) => b[1] - a[1]).slice(0, MAX_SEEN));
}

function save(): void {
    try {
        seen = { threads: recent(seen.threads), projects: recent(seen.projects) };
        globalThis.localStorage?.setItem(STORAGE_KEY, JSON.stringify(seen));
    } catch {
        // Storage can be unavailable or full; the in-memory record still hides dots this run.
    }
}

export function markThreadSeen(threadId: string, at: number): void {
    const next = Math.max(at, seen.threads[threadId] ?? 0);
    if (seen.threads[threadId] === next) return;
    seen = { ...seen, threads: { ...seen.threads, [threadId]: next } };
    save();
    changed();
}

// Opening a project reads every thread it has at that moment; later activity raises a dot.
export function markProjectSeen(project: ProjectSummary, at: number): void {
    const next = Math.max(at, seen.projects[project.id] ?? 0);
    if (seen.projects[project.id] === next) return;
    seen = { ...seen, projects: { ...seen.projects, [project.id]: next } };
    save();
    changed();
}

export function threadIsUnread(threadId: string, projectId: string, updatedAt: number | undefined): boolean {
    if (updatedAt === undefined) return false;
    const at = Math.max(seen.threads[threadId] ?? 0, seen.projects[projectId] ?? 0);
    return updatedAt > at;
}

export function useThreadSeenRevision(): number {
    return useSyncExternalStore(
        (listener) => {
            listeners.add(listener);
            return () => listeners.delete(listener);
        },
        () => revision,
        () => revision,
    );
}
