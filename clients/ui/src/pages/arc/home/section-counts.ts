import type { HealthMark, HealthReport, HealthWarning, LaterTask } from "../../../../../../packages/arc/src/health/report-types.ts";
import type { ArcHomeSection } from "../../../protocol/arcHomeSettings.ts";
import { holdingTasks, openSuggestions } from "./home-lists.ts";
import { ARC_HOME_TITLES } from "./section-order.ts";
import type { PriorityCounts } from "./section-props.ts";

export interface SnoozedWarning {
    readonly warning: HealthWarning;
    readonly until: string | null;
}

export interface VisibleWarnings {
    shown: HealthWarning[];
    hidden: number;
}

// A snooze holds until its time passes; a null time holds until someone restores it.
export function snoozeHolds(mark: HealthMark, now: Date): boolean {
    if (mark.kind !== "warning") return false;
    return mark.until === null || Date.parse(mark.until) > now.getTime();
}

export function visibleWarnings(report: HealthReport, marks: readonly HealthMark[], now: Date): VisibleWarnings {
    const held = new Set(marks.filter((mark) => snoozeHolds(mark, now)).map((mark) => mark.key));
    const shown = report.warnings.filter((warning) => !held.has(warning.key));
    return { shown, hidden: report.warnings.length - shown.length };
}

// The warnings a held snooze hides, with the time each one holds until.
export function snoozedWarnings(report: HealthReport, marks: readonly HealthMark[], now: Date): SnoozedWarning[] {
    const held = new Map(marks.filter((mark) => snoozeHolds(mark, now)).map((mark) => [mark.key, mark]));
    const rows: SnoozedWarning[] = [];
    for (const warning of report.warnings) {
        const mark = held.get(warning.key);
        if (mark !== undefined) rows.push({ warning, until: mark.until });
    }
    return rows;
}

// Every row the Dependencies section can list.
export function dependencyCount(report: HealthReport): number {
    return report.chains.length + report.possibleLinks.length + report.outside.length + report.related.length;
}

// Open tasks waiting on another open task in a recorded chain or on outside work.
export function waitingCount(report: HealthReport): number {
    const waiting = new Set<string>(report.chains.flatMap((chain) => chain.tasks.slice(1)));
    for (const link of report.outside) for (const id of link.waiting) waiting.add(id);
    return waiting.size;
}

// Priorities are counted from open tasks by the page, not from the report.
export function sectionCount(
    section: Exclude<ArcHomeSection, "priorities">,
    report: HealthReport,
    marks: readonly HealthMark[],
    later: readonly LaterTask[],
    available: ReadonlySet<string>,
    now: Date,
): number {
    if (section === "warnings") return visibleWarnings(report, marks, now).shown.length + holdingTasks(later).length;
    if (section === "dependencies") return dependencyCount(report);
    return openSuggestions(report.suggestions, later, available).length;
}

// The words after a section's title. Null when the section has no count to show.
export function sectionCountLabel(section: ArcHomeSection, count: number | null): string | null {
    if (count === null) return null;
    if (section === "priorities") return `${count} open`;
    return String(count);
}

export interface SectionHeadInput {
    readonly report: HealthReport | null;
    readonly marks: readonly HealthMark[];
    readonly later: readonly LaterTask[];
    readonly available: ReadonlySet<string>;
    readonly now: Date;
    readonly priorityCounts: PriorityCounts | null;
}

export interface SectionHeads {
    readonly titles: Readonly<Record<ArcHomeSection, string>>;
    readonly tails: Readonly<Record<ArcHomeSection, string | null>>;
}

// Titles and tails: "3 warnings" with "1 snoozed", "Dependencies" with "11 waiting", and so on.
// Tails are null before the first read or when there is nothing to say.
export function sectionHeads({ report, marks, later, available, now, priorityCounts }: SectionHeadInput): SectionHeads {
    const openTotal = priorityCounts === null ? null : [...priorityCounts.values()].reduce((sum, count) => sum + count, 0);
    const warningCount = report === null ? null : sectionCount("warnings", report, marks, later, available, now);
    const snoozed = report === null ? 0 : snoozedWarnings(report, marks, now).length;
    const waiting = report === null ? 0 : waitingCount(report);
    return {
        titles: {
            ...ARC_HOME_TITLES,
            warnings: warningCount === null ? ARC_HOME_TITLES.warnings : `${warningCount} ${warningCount === 1 ? "warning" : "warnings"}`,
        },
        tails: {
            warnings: snoozed > 0 ? `${snoozed} snoozed` : null,
            dependencies: waiting > 0 ? `${waiting} waiting` : null,
            suggested: null,
            priorities: sectionCountLabel("priorities", openTotal),
        },
    };
}
