import type { HealthChain } from "./types.ts";
import type { HealthGraph } from "./graph.ts";

const minimumChainLength = 3;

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
