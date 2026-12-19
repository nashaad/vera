import type { HealthLink, HealthTask } from "./types.ts";

export interface HealthGraph {
    ids: string[];
    tasks: HealthTask[];
    prerequisites: number[][];
    dependents: number[][];
    lookup: Map<string, number>;
}

export interface WalkState {
    seen: Int32Array;
    mark: number;
}

export function compareIds(a: string, b: string): number {
    if (a < b) return -1;
    if (a > b) return 1;
    return 0;
}

export function priorityRank(priority: number): number {
    return priority === 0 ? 6 : priority;
}

export function isUrgent(priority: number): boolean {
    return priority === 1 || priority === 2;
}

export function isOpenLink(link: HealthLink): boolean {
    return link.status !== "done" && link.status !== "failed" && !link.archived;
}

export function buildGraph(tasks: HealthTask[]): HealthGraph {
    const sorted = [...tasks].sort((a, b) => compareIds(a.id, b.id));
    const lookup = new Map<string, number>();
    sorted.forEach((task, index) => lookup.set(task.id, index));
    const prerequisites = sorted.map(task => openPrerequisites(task.waitsOn, lookup));
    const dependents: number[][] = sorted.map(() => []);
    prerequisites.forEach((targets, from) => {
        for (const to of targets) dependents[to]?.push(from);
    });
    return { ids: sorted.map(task => task.id), tasks: sorted, prerequisites, dependents, lookup };
}

function openPrerequisites(links: HealthLink[], lookup: Map<string, number>): number[] {
    const found = new Set<number>();
    for (const link of links) {
        const index = lookup.get(link.id);
        if (index !== undefined && isOpenLink(link)) found.add(index);
    }
    return [...found].sort((a, b) => a - b);
}

export function createWalkState(size: number): WalkState {
    return { seen: new Int32Array(size), mark: 0 };
}

// Visits every node reachable from `start` along `edges`, except `start` itself.
export function walk(edges: number[][], start: number, state: WalkState, visit: (node: number) => void): void {
    state.mark += 1;
    state.seen[start] = state.mark;
    const stack = [start];
    for (let node = stack.pop(); node !== undefined; node = stack.pop()) {
        for (const next of edges[node] ?? []) {
            if (state.seen[next] === state.mark) continue;
            state.seen[next] = state.mark;
            visit(next);
            stack.push(next);
        }
    }
}
