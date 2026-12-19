import type { HealthGraph } from "./graph.ts";

interface TarjanFrame {
    node: number;
    next: number;
}

// Iterative Tarjan: a long chain must not exhaust the call stack.
export function stronglyConnected(edges: number[][]): number[][] {
    const size = edges.length;
    const order = new Int32Array(size).fill(-1);
    const low = new Int32Array(size);
    const onStack = new Uint8Array(size);
    const stack: number[] = [];
    const components: number[][] = [];
    let counter = 0;
    for (let root = 0; root < size; root++) {
        if (order[root] !== -1) continue;
        const frames: TarjanFrame[] = [{ node: root, next: 0 }];
        order[root] = low[root] = counter++;
        stack.push(root);
        onStack[root] = 1;
        while (frames.length > 0) {
            const frame = frames[frames.length - 1];
            if (!frame) break;
            const targets = edges[frame.node] ?? [];
            if (frame.next < targets.length) {
                const to = targets[frame.next++] ?? -1;
                if (order[to] === -1) {
                    order[to] = low[to] = counter++;
                    stack.push(to);
                    onStack[to] = 1;
                    frames.push({ node: to, next: 0 });
                } else if (onStack[to] === 1) {
                    low[frame.node] = Math.min(low[frame.node] ?? 0, order[to] ?? 0);
                }
                continue;
            }
            frames.pop();
            const parent = frames[frames.length - 1];
            if (parent) low[parent.node] = Math.min(low[parent.node] ?? 0, low[frame.node] ?? 0);
            if (low[frame.node] === order[frame.node]) components.push(popComponent(stack, onStack, frame.node));
        }
    }
    return components;
}

function popComponent(stack: number[], onStack: Uint8Array, root: number): number[] {
    const members: number[] = [];
    let node: number | undefined;
    do {
        node = stack.pop();
        if (node === undefined) break;
        onStack[node] = 0;
        members.push(node);
    } while (node !== root);
    return members.sort((a, b) => a - b);
}

export interface LoopGroup {
    members: number[];
    loop: number[];
}

// Tasks that all wait on each other form one group. Each group gives its shortest loop through its lowest task.
export function findLoopGroups(graph: HealthGraph): LoopGroup[] {
    const groups: LoopGroup[] = [];
    for (const members of stronglyConnected(graph.prerequisites)) {
        const first = members[0];
        if (first === undefined) continue;
        const waitsOnItself = (graph.prerequisites[first] ?? []).includes(first);
        if (members.length === 1 && !waitsOnItself) continue;
        groups.push({ members, loop: shortestLoop(graph, first, new Set(members)) });
    }
    return groups;
}

function shortestLoop(graph: HealthGraph, start: number, inside: Set<number>): number[] {
    const cameFrom = new Map<number, number>();
    const queue = [start];
    for (const node of queue) {
        for (const next of graph.prerequisites[node] ?? []) {
            if (next === start) return pathBack(cameFrom, start, node);
            if (!inside.has(next) || cameFrom.has(next)) continue;
            cameFrom.set(next, node);
            queue.push(next);
        }
    }
    return [start];
}

function pathBack(cameFrom: Map<number, number>, start: number, end: number): number[] {
    const path: number[] = [];
    for (let node = end; node !== start; node = cameFrom.get(node) ?? start) path.push(node);
    return [start, ...path.reverse()];
}
