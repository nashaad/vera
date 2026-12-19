import type { ConcentrationFinding, InversionFinding } from "./types.ts";
import { createWalkState, isUrgent, priorityRank, walk, type HealthGraph } from "./graph.ts";

export interface UrgentWaiters {
    p1Waiting: number[][];
    inversionWaiting: number[][];
}

// One forward walk per P1 or P2 task: every task it waits on, directly or not, records it.
export function urgentWaiters(graph: HealthGraph): UrgentWaiters {
    const size = graph.ids.length;
    const p1Waiting: number[][] = Array.from({ length: size }, () => []);
    const inversionWaiting: number[][] = Array.from({ length: size }, () => []);
    const state = createWalkState(size);
    graph.tasks.forEach((source, from) => {
        if (!isUrgent(source.priority)) return;
        const sourceRank = priorityRank(source.priority);
        walk(graph.prerequisites, from, state, node => {
            if (source.priority === 1) p1Waiting[node]?.push(from);
            const nodeRank = priorityRank(graph.tasks[node]?.priority ?? 0);
            if (nodeRank > sourceRank) inversionWaiting[node]?.push(from);
        });
    });
    return { p1Waiting, inversionWaiting };
}

export function concentrationFindings(graph: HealthGraph, waiters: UrgentWaiters): ConcentrationFinding[] {
    const candidates = graph.ids.map((_, node) => node).filter(node => (waiters.p1Waiting[node] ?? []).length >= 2);
    const reachedFromCandidate = flagDownstream(graph.dependents, candidates);
    return candidates
        .filter(node => !reachedFromCandidate[node])
        .map(node => ({
            kind: "concentration" as const,
            prerequisite: graph.ids[node] ?? "",
            waiting: idsOf(graph, waiters.p1Waiting[node] ?? []),
        }));
}

export function inversionFindings(graph: HealthGraph, waiters: UrgentWaiters): InversionFinding[] {
    return graph.ids
        .map((_, node) => node)
        .filter(node => (waiters.inversionWaiting[node] ?? []).length > 0)
        .map(node => ({
            kind: "inversion" as const,
            prerequisite: graph.ids[node] ?? "",
            waiting: idsOf(graph, waiters.inversionWaiting[node] ?? []),
        }));
}

// Marks every node that some seed reaches by following at least one edge.
// A seed that is reached this way sits downstream of another seed.
function flagDownstream(edges: number[][], seeds: number[]): Uint8Array {
    const flagged = new Uint8Array(edges.length);
    const queued = new Uint8Array(edges.length);
    const stack = [...seeds];
    for (const seed of seeds) queued[seed] = 1;
    for (let node = stack.pop(); node !== undefined; node = stack.pop()) {
        for (const next of edges[node] ?? []) {
            flagged[next] = 1;
            if (queued[next] === 1) continue;
            queued[next] = 1;
            stack.push(next);
        }
    }
    return flagged;
}

function idsOf(graph: HealthGraph, nodes: number[]): string[] {
    return nodes.map(node => graph.ids[node] ?? "").sort();
}
