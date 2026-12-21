import { buildGraph, compareIds, isOpenLink, type HealthGraph } from "./graph.ts";
import { chainsFor, rankedChainsFor } from "./chains.ts";
import { findLoopGroups } from "./cycles.ts";
import { impactRows } from "./impact.ts";
import { projectFacts } from "./projects.ts";
import { possibleLinks } from "./mentions.ts";
import { concentrationFindings, inversionFindings, urgentWaiters } from "./urgency.ts";
import { cycleFindings, queueOrderFindings, sortFindings, stuckFindings } from "./findings.ts";
import type { HealthChain, HealthFinding, HealthRankedChain, HealthImpact, HealthInput, HealthOutside, HealthProject, HealthTask, PossibleLink } from "./types.ts";

export interface HealthCounts {
    open: number;
    byPriority: number[];
    inProgress: number;
    blocked: number;
    queued: number;
}

export interface HealthFacts {
    counts: HealthCounts;
    findings: HealthFinding[];
    chains: HealthChain[];
    rankedChains: HealthRankedChain[];
    impact: HealthImpact[];
    possibleLinks: PossibleLink[];
    projects: HealthProject[];
    titleOnly: string[];
    outside: HealthOutside[];
}

export function assessFacts(input: HealthInput): HealthFacts {
    const graph = buildGraph(input.tasks);
    const loopGroups = findLoopGroups(graph);
    const waiters = urgentWaiters(graph);
    const cyclic = new Set(loopGroups.flatMap(group => group.members));
    const findings = sortFindings(
        [
            ...concentrationFindings(graph, waiters),
            ...inversionFindings(graph, waiters),
            ...cycleFindings(graph, loopGroups),
            ...stuckFindings(graph),
            ...queueOrderFindings(graph),
        ],
        graph,
    );
    return {
        counts: countTasks(input.tasks),
        findings,
        chains: chainsFor(graph, cyclic),
        rankedChains: rankedChainsFor(graph, cyclic),
        impact: impactRows(graph),
        possibleLinks: possibleLinks(graph),
        projects: projectFacts(input),
        titleOnly: titleOnlyIds(graph),
        outside: outsideLinks(graph),
    };
}

function countTasks(tasks: HealthTask[]): HealthCounts {
    const byPriority = [0, 0, 0, 0, 0, 0];
    let inProgress = 0;
    let blocked = 0;
    let queued = 0;
    for (const task of tasks) {
        if (task.priority >= 0 && task.priority <= 5) byPriority[task.priority] = (byPriority[task.priority] ?? 0) + 1;
        if (task.status === "in_progress") inProgress += 1;
        if (task.status === "blocked") blocked += 1;
        if (task.queuePosition !== null) queued += 1;
    }
    return { open: tasks.length, byPriority, inProgress, blocked, queued };
}

function titleOnlyIds(graph: HealthGraph): string[] {
    return graph.tasks.filter(task => task.body.trim() === "").map(task => task.id);
}

function outsideLinks(graph: HealthGraph): HealthOutside[] {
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
