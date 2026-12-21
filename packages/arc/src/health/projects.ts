import type { HealthFinished, HealthInput, HealthProject } from "./types.ts";
import { isUrgent } from "./graph.ts";

const dayMs = 24 * 60 * 60 * 1000;
const bulkCloseSize = 10;
const bulkCloseMs = 60 * 1000;

interface ProjectTally {
    open: number;
    urgent: number;
    inProgress: number;
    finishedLast30Days: number;
    closedInBulkLast30Days: number;
    lastFinishedAt: string | null;
    lastFinishedMs: number;
}

// Only finishes count as progress. Edits and priority changes are ignored, and tasks closed in bulk are counted apart.
export function projectFacts(input: HealthInput): HealthProject[] {
    const nowMs = Date.parse(input.now);
    const tallies = new Map<string, ProjectTally>();
    for (const task of input.tasks) {
        if (task.project === null) continue;
        const tally = tallyFor(tallies, task.project);
        tally.open += 1;
        if (isUrgent(task.priority)) tally.urgent += 1;
        if (task.status === "in_progress") tally.inProgress += 1;
    }
    const closedInBulk = bulkCloses(input.finished);
    for (const finished of input.finished) {
        if (finished.project === null) continue;
        const tally = tallyFor(tallies, finished.project);
        const finishedMs = Date.parse(finished.finishedAt);
        const isRecent = finishedMs >= nowMs - 30 * dayMs && finishedMs <= nowMs;
        if (closedInBulk.has(finished)) {
            if (isRecent) tally.closedInBulkLast30Days += 1;
            continue;
        }
        if (isRecent) tally.finishedLast30Days += 1;
        if (finishedMs > tally.lastFinishedMs) {
            tally.lastFinishedMs = finishedMs;
            tally.lastFinishedAt = finished.finishedAt;
        }
    }
    return [...tallies.entries()]
        .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
        .map(([project, tally]) => ({
            project,
            open: tally.open,
            urgent: tally.urgent,
            inProgress: tally.inProgress,
            finishedLast30Days: tally.finishedLast30Days,
            closedInBulkLast30Days: tally.closedInBulkLast30Days,
            lastFinishedAt: tally.lastFinishedAt,
        }));
}

// Every task in a run of ten or more finishes that took at most one minute.
export function bulkCloses(finished: HealthFinished[]): Set<HealthFinished> {
    const byTime = finished
        .map(task => ({ task, ms: Date.parse(task.finishedAt) }))
        .sort((a, b) => a.ms - b.ms);
    const bulk = new Set<HealthFinished>();
    for (let start = 0; start + bulkCloseSize <= byTime.length; start++) {
        const run = byTime.slice(start, start + bulkCloseSize);
        const tookMs = run[run.length - 1]!.ms - run[0]!.ms;
        if (tookMs <= bulkCloseMs) for (const close of run) bulk.add(close.task);
    }
    return bulk;
}

function tallyFor(tallies: Map<string, ProjectTally>, project: string): ProjectTally {
    const existing = tallies.get(project);
    if (existing) return existing;
    const fresh: ProjectTally = {
        open: 0,
        urgent: 0,
        inProgress: 0,
        finishedLast30Days: 0,
        closedInBulkLast30Days: 0,
        lastFinishedAt: null,
        lastFinishedMs: Number.NEGATIVE_INFINITY,
    };
    tallies.set(project, fresh);
    return fresh;
}
