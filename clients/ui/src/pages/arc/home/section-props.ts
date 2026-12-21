import type { ReactNode } from "react";

import type { HealthMark, HealthReport, LaterTask } from "../../../../../../packages/arc/src/health/report-types.ts";
import type { HomeWrites } from "./use-home-writes.ts";

export interface HomeSectionProps {
    readonly report: HealthReport;
    readonly marks: readonly HealthMark[];
    readonly later: readonly LaterTask[];
    readonly now: Date;
    // Titles of tasks by id, for the rows that name a task.
    readonly taskTitles: ReadonlyMap<string, string>;
    // Ids of the suggested tasks that are open, not queued, and neither in progress nor in review.
    readonly available: ReadonlySet<string>;
    readonly openTask: (id: string) => void;
    readonly writes: HomeWrites;
    // Opens the existing New task form with this title. Absent when the page cannot create tasks.
    readonly onNewTask?: (title: string) => void;
}

// How many open tasks have each priority, from 1 to 5, and 0 for tasks without one.
export type PriorityCounts = ReadonlyMap<number, number>;

// Open P1 and P2 tasks: how many there are, how many are drafts and how many are in progress.
export interface HighPriorityCounts {
    readonly open: number;
    readonly drafts: number;
    readonly inProgress: number;
}

export interface PrioritySectionProps {
    readonly counts: PriorityCounts;
    readonly highPriority: HighPriorityCounts | null;
    readonly openPriority: (priority: number) => void;
    readonly onTriage: () => void;
    readonly triageNotice: ReactNode;
}
