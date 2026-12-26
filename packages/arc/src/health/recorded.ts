import { rankedChainsFor } from "./chains.ts";
import { findLoopGroups } from "./cycles.ts";
import { readAllPages, toHealthTask, type HealthTaskSource } from "./gather.ts";
import { buildGraph, type HealthGraph } from "./graph.ts";
import { outsideLinks } from "./outside.ts";
import type { TaskTitle } from "./report-types.ts";
import type { HealthOutside, HealthRankedChain, HealthTask } from "./types.ts";

// The dependencies recorded in Arc, worked out from the open tasks as they are now.
export interface RecordedDependencies {
    // Largest first, at most 50.
    chains: HealthRankedChain[];
    outside: HealthOutside[];
    // The tasks on a chain's path.
    tasks: TaskTitle[];
}

export async function readRecordedDependencies(source: HealthTaskSource): Promise<RecordedDependencies> {
    const open = await readAllPages(source, { state: "open" }, task => toHealthTask({ ...task, body: "" }));
    return recordedDependencies(open);
}

export function recordedDependencies(open: HealthTask[]): RecordedDependencies {
    const graph = buildGraph(open);
    const cyclic = new Set(findLoopGroups(graph).flatMap(group => group.members));
    const chains = rankedChainsFor(graph, cyclic);
    return { chains, outside: outsideLinks(graph), tasks: titlesOnPaths(graph, chains) };
}

function titlesOnPaths(graph: HealthGraph, chains: HealthRankedChain[]): TaskTitle[] {
    const ids = new Set(chains.flatMap(chain => chain.tasks));
    return graph.tasks.filter(task => ids.has(task.id)).map(task => ({ taskId: task.id, title: task.title }));
}
