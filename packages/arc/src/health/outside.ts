import { compareIds, isOpenLink, type HealthGraph } from "./graph.ts";
import type { HealthOutside } from "./types.ts";

// Open work that is not in the graph, such as a todo, with the tasks that wait on it.
export function outsideLinks(graph: HealthGraph): HealthOutside[] {
    const waitingById = new Map<string, string[]>();
    for (const task of graph.tasks) {
        for (const link of task.waitsOn) {
            if (!isOpenLink(link) || graph.lookup.has(link.id)) continue;
            const waiting = waitingById.get(link.id) ?? [];
            waiting.push(task.id);
            waitingById.set(link.id, waiting);
        }
    }
    return [...waitingById]
        .map(([id, waiting]) => ({ id, waiting }))
        .sort((a, b) => compareIds(a.id, b.id));
}
