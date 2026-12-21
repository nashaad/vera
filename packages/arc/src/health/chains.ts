import type { HealthChain, HealthRankedChain } from "./types.ts";
import { compareIds, createWalkState, walk, type HealthGraph, type WalkState } from "./graph.ts";

const minimumChainLength = 3;
const minimumWaiting = 2;
const MAX_PATH = 50;
const MAX_OTHERS = 20;
const MAX_RANKED = 50;

// Longest waits-on paths through tasks outside every loop, one chain per end task.
export function chainsFor(graph: HealthGraph, cyclic: Set<number>): HealthChain[] {
    const size = graph.ids.length;
    const inDag = (node: number): boolean => !cyclic.has(node);
    const pending = new Int32Array(size);
    const depth = new Int32Array(size).fill(1);
    const parent = new Int32Array(size).fill(-1);
    const ready: number[] = [];
    for (let node = 0; node < size; node++) {
        if (!inDag(node)) continue;
        const count = (graph.prerequisites[node] ?? []).filter(inDag).length;
        pending[node] = count;
        if (count === 0) ready.push(node);
    }
    for (let i = 0; i < ready.length; i++) {
        const node = ready[i] ?? -1;
        const nodeDepth = depth[node] ?? 0;
        for (const next of graph.dependents[node] ?? []) {
            if (!inDag(next)) continue;
            if (nodeDepth + 1 > (depth[next] ?? 0)) {
                depth[next] = nodeDepth + 1;
                parent[next] = node;
            }
            pending[next] = (pending[next] ?? 0) - 1;
            if (pending[next] === 0) ready.push(next);
        }
    }
    const chains: HealthChain[] = [];
    for (let end = 0; end < size; end++) {
        if (!inDag(end) || (depth[end] ?? 0) < minimumChainLength) continue;
        if ((graph.dependents[end] ?? []).some(inDag)) continue;
        chains.push({ tasks: chainTo(graph, end, parent) });
    }
    return chains;
}

function chainTo(graph: HealthGraph, end: number, parent: Int32Array): string[] {
    const ids: string[] = [];
    for (let node = end; node !== -1; node = parent[node] ?? -1) {
        ids.push(graph.ids[node] ?? "");
    }
    return ids.reverse();
}

interface Candidate {
    node: number;
    waiting: number;
    length: number;
}

// One entry per open task that waits on nothing and has at least two tasks behind it, largest first.
export function rankedChainsFor(graph: HealthGraph, cyclic: Set<number>): HealthRankedChain[] {
    const heights = pathHeights(graph, cyclic);
    const state = createWalkState(graph.ids.length);
    const candidates: Candidate[] = [];
    for (let node = 0; node < graph.ids.length; node++) {
        if (!isStart(graph, node, cyclic)) continue;
        const waiting = waitingCount(graph, node, state);
        if (waiting >= minimumWaiting) candidates.push({ node, waiting, length: heights[node] ?? 0 });
    }
    candidates.sort((a, b) => b.waiting - a.waiting || b.length - a.length || compareIds(idOf(graph, a.node), idOf(graph, b.node)));
    return candidates.slice(0, MAX_RANKED).map(candidate => rankedChainFrom(graph, candidate.node, heights, cyclic, state));
}

function isStart(graph: HealthGraph, node: number, cyclic: Set<number>): boolean {
    return !cyclic.has(node) && (graph.prerequisites[node] ?? []).length === 0;
}

function idOf(graph: HealthGraph, node: number): string {
    return graph.ids[node] ?? "";
}

function waitingCount(graph: HealthGraph, start: number, state: WalkState): number {
    let count = 0;
    walk(graph.dependents, start, state, () => { count += 1; });
    return count;
}

function waitingNodes(graph: HealthGraph, start: number, state: WalkState): number[] {
    const nodes: number[] = [];
    walk(graph.dependents, start, state, node => nodes.push(node));
    return nodes;
}

// Longest path through tasks outside every loop, measured in tasks, computed from the end of the graph back.
// Each task is handled after all of its dependents, so no recursion is needed.
function pathHeights(graph: HealthGraph, cyclic: Set<number>): Int32Array {
    const size = graph.ids.length;
    const heights = new Int32Array(size);
    const pendingDependents = new Int32Array(size);
    const ready: number[] = [];
    for (let node = 0; node < size; node++) {
        if (cyclic.has(node)) continue;
        pendingDependents[node] = (graph.dependents[node] ?? []).filter(next => !cyclic.has(next)).length;
        if (pendingDependents[node] === 0) ready.push(node);
    }
    for (let i = 0; i < ready.length; i++) {
        const node = ready[i] ?? -1;
        heights[node] = 1 + tallestDependentHeight(graph, node, heights, cyclic);
        for (const prerequisite of graph.prerequisites[node] ?? []) {
            if (cyclic.has(prerequisite)) continue;
            pendingDependents[prerequisite] = (pendingDependents[prerequisite] ?? 0) - 1;
            if (pendingDependents[prerequisite] === 0) ready.push(prerequisite);
        }
    }
    return heights;
}

function tallestDependentHeight(graph: HealthGraph, node: number, heights: Int32Array, cyclic: Set<number>): number {
    let tallest = 0;
    for (const next of graph.dependents[node] ?? []) {
        if (!cyclic.has(next)) tallest = Math.max(tallest, heights[next] ?? 0);
    }
    return tallest;
}

// Each step takes the tallest dependent. Dependents are listed in task order, so the first tallest one has the lowest number.
function longestPath(graph: HealthGraph, start: number, heights: Int32Array, cyclic: Set<number>): number[] {
    const path = [start];
    let node = tallestDependent(graph, start, heights, cyclic);
    while (node !== -1) {
        path.push(node);
        node = tallestDependent(graph, node, heights, cyclic);
    }
    return path;
}

function tallestDependent(graph: HealthGraph, node: number, heights: Int32Array, cyclic: Set<number>): number {
    let best = -1;
    for (const next of graph.dependents[node] ?? []) {
        if (cyclic.has(next)) continue;
        if (best === -1 || (heights[next] ?? 0) > (heights[best] ?? 0)) best = next;
    }
    return best;
}

function rankedChainFrom(graph: HealthGraph, start: number, heights: Int32Array, cyclic: Set<number>, state: WalkState): HealthRankedChain {
    const path = longestPath(graph, start, heights, cyclic);
    const onPath = new Set(path);
    const waiting = waitingNodes(graph, start, state);
    const others = waiting.filter(node => !onPath.has(node)).sort((a, b) => a - b).slice(0, MAX_OTHERS);
    return {
        tasks: path.slice(0, MAX_PATH).map(node => idOf(graph, node)),
        others: others.map(node => idOf(graph, node)),
        waiting: waiting.length,
    };
}
