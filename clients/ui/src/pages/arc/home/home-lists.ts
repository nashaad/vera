import type { HealthSuggestion, LaterTask, ProposedPriority, UnratedTask } from "../../../../../../packages/arc/src/health/report-types.ts";

const DAY_MS = 86_400_000;

export interface RateableProposal {
    readonly taskId: string;
    readonly title: string;
    readonly priority: ProposedPriority["priority"];
    readonly reason: string;
}

// The time a hide lasts from `now`. Null holds until someone restores it.
export function hideUntil(days: number | null, now: Date): string | null {
    return days === null ? null : new Date(now.getTime() + days * DAY_MS).toISOString();
}

// "until 24 Dec 2026" or "until restored", after "Snoozed" or "Set aside".
export function untilLabel(until: string | null): string {
    if (until === null) return "until restored";
    return `until ${new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short", year: "numeric" }).format(new Date(until))}`;
}

// A set-aside task that holds up open work is shown in Things to do, where it cannot be snoozed.
export function holdingTasks(later: readonly LaterTask[]): LaterTask[] {
    return later.filter((item) => item.waiting.length + item.moreWaiting > 0);
}

// A suggestion for a task shows only while the task can still be picked up and is not set aside.
export function openSuggestions(
    suggestions: readonly HealthSuggestion[],
    later: readonly LaterTask[],
    available: ReadonlySet<string>,
): HealthSuggestion[] {
    const aside = new Set(later.map((item) => item.taskId));
    return suggestions.filter((item) => item.taskId === null || (available.has(item.taskId) && !aside.has(item.taskId)));
}

// Proposals show only while the task still has no priority and is not set aside.
export function rateableProposals(
    proposals: readonly ProposedPriority[],
    unrated: readonly UnratedTask[],
    later: readonly LaterTask[],
): RateableProposal[] {
    const titles = new Map(unrated.map((item) => [item.taskId, item.title]));
    const aside = new Set(later.map((item) => item.taskId));
    const rows: RateableProposal[] = [];
    for (const proposal of proposals) {
        const title = titles.get(proposal.taskId);
        if (title !== undefined && !aside.has(proposal.taskId)) rows.push({ ...proposal, title });
    }
    return rows;
}
