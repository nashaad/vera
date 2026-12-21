import type { HealthImpact } from "./types.ts";
import { createWalkState, isUrgent, walk, type HealthGraph } from "./graph.ts";

// For each task that something waits on: every task waiting on it, directly or not.
export function impactRows(graph: HealthGraph): HealthImpact[] {
    const state = createWalkState(graph.ids.length);
    const rows: HealthImpact[] = [];
    graph.ids.forEach((id, node) => {
        const direct = graph.dependents[node]?.length ?? 0;
        if (direct === 0) return;
        let total = 0;
        let urgent = 0;
        walk(graph.dependents, node, state, waiter => {
            total += 1;
            if (isUrgent(graph.tasks[waiter]?.priority ?? 0)) urgent += 1;
        });
        rows.push({ id, direct, total, urgent });
    });
    return rows.sort((a, b) => b.urgent - a.urgent || b.total - a.total || (a.id < b.id ? -1 : 1));
}
