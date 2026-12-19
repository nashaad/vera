import type { CycleFinding, HealthFinding, QueueOrderFinding, StuckFinding } from "./types.ts";
import type { LoopGroup } from "./cycles.ts";
import { priorityRank, type HealthGraph } from "./graph.ts";

export function cycleFindings(graph: HealthGraph, groups: LoopGroup[]): CycleFinding[] {
    return groups.map(group => ({
        kind: "cycle",
        tasks: group.loop.map(node => graph.ids[node] ?? ""),
        groupSize: group.members.length,
    }));
}

export function stuckFindings(graph: HealthGraph): StuckFinding[] {
    const findings: StuckFinding[] = [];
    for (const task of graph.tasks) {
        for (const link of task.waitsOn) {
            if (link.status === "done") continue;
            if (link.status === "failed") {
                findings.push({ kind: "stuck", task: task.id, waitsOn: link.id, reason: "failed" });
            } else if (link.archived) {
                findings.push({ kind: "stuck", task: task.id, waitsOn: link.id, reason: "archived" });
            }
        }
    }
    return findings;
}

const startedStatuses = new Set(["in_progress", "review"]);

// Lower queue position is worked first. A prerequisite that is already being worked on needs no place in the queue.
export function queueOrderFindings(graph: HealthGraph): QueueOrderFinding[] {
    const findings: QueueOrderFinding[] = [];
    graph.tasks.forEach((task, node) => {
        if (task.queuePosition === null) return;
        for (const prerequisite of graph.prerequisites[node] ?? []) {
            const before = graph.tasks[prerequisite];
            if (!before || startedStatuses.has(before.status)) continue;
            if (before.queuePosition === null) {
                findings.push({ kind: "queueOrder", task: task.id, prerequisite: before.id, reason: "notQueued" });
            } else if (before.queuePosition > task.queuePosition) {
                findings.push({ kind: "queueOrder", task: task.id, prerequisite: before.id, reason: "queuedLater" });
            }
        }
    });
    return findings;
}

interface SortKey {
    best: number;
    kind: string;
    id: string;
}

// Best priority involved first, then kind, then the finding's primary id.
export function sortFindings(findings: HealthFinding[], graph: HealthGraph): HealthFinding[] {
    const rankOf = (id: string): number => {
        const index = graph.lookup.get(id);
        return index === undefined ? 6 : priorityRank(graph.tasks[index]?.priority ?? 0);
    };
    const keyed = findings.map(finding => ({ finding, key: keyOf(finding, rankOf) }));
    keyed.sort((a, b) => compare(a.key, b.key));
    return keyed.map(entry => entry.finding);
}

function keyOf(finding: HealthFinding, rankOf: (id: string) => number): SortKey {
    const involved = involvedIds(finding);
    const best = Math.min(...involved.map(rankOf));
    return { best, kind: finding.kind, id: primaryId(finding) };
}

function involvedIds(finding: HealthFinding): string[] {
    switch (finding.kind) {
        case "concentration":
        case "inversion":
            return [finding.prerequisite, ...finding.waiting];
        case "cycle":
            return finding.tasks;
        case "stuck":
            return [finding.task];
        case "queueOrder":
            return [finding.task, finding.prerequisite];
    }
}

function primaryId(finding: HealthFinding): string {
    switch (finding.kind) {
        case "concentration":
        case "inversion":
            return finding.prerequisite;
        case "cycle":
            return finding.tasks[0] ?? "";
        case "stuck":
        case "queueOrder":
            return finding.task;
    }
}

function compare(a: SortKey, b: SortKey): number {
    if (a.best !== b.best) return a.best - b.best;
    if (a.kind !== b.kind) return a.kind < b.kind ? -1 : 1;
    if (a.id === b.id) return 0;
    return a.id < b.id ? -1 : 1;
}
