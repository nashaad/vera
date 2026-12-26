import type { HealthReport } from "../../../../../../packages/arc/src/health/report-types.ts";
import type { ArcHomeSection } from "../../../protocol/arcHomeSettings.ts";
import { ARC_HOME_TITLES } from "./section-order.ts";
import type { PriorityCounts } from "./section-props.ts";
import type { ThingsToDo } from "./things-to-do.ts";

export interface SectionTail {
    readonly text: string;
    readonly progress: { readonly done: number; readonly total: number } | null;
}

// Every row the Dependencies section can list.
export function dependencyCount(report: HealthReport): number {
    return report.chains.length + report.possibleLinks.length + report.outside.length + report.related.length;
}

// The dependencies recorded in Arc, from a saved report or read from the open tasks.
export type DependencyLists = Pick<HealthReport, "chains" | "outside">;

// Open tasks waiting on another open task in a chain or on outside work.
export function waitingCount(report: DependencyLists): number {
    const waiting = new Set<string>(report.chains.flatMap((chain) => chain.tasks.slice(1)));
    for (const chain of report.chains) for (const id of chain.others) waiting.add(id);
    for (const link of report.outside) for (const id of link.waiting) waiting.add(id);
    return waiting.size;
}

export interface SectionHeadInput {
    readonly dependencies: DependencyLists | null;
    readonly things: ThingsToDo | null;
    readonly priorityCounts: PriorityCounts | null;
}

export interface SectionHeads {
    readonly titles: Readonly<Record<ArcHomeSection, string>>;
    readonly tails: Readonly<Record<ArcHomeSection, SectionTail | null>>;
}

function plainTail(text: string | null): SectionTail | null {
    return text === null ? null : { text, progress: null };
}

function warningsTitle(things: ThingsToDo | null): string {
    const count = things?.cards.length ?? 0;
    if (count === 0) return ARC_HOME_TITLES.warnings;
    return `${count} ${count === 1 ? "thing" : "things"} to do`;
}

function warningsTail(things: ThingsToDo | null): SectionTail | null {
    if (things === null || things.done.length === 0) return null;
    const done = things.done.length;
    const total = things.cards.length + done;
    return { text: `${done} of ${total} done`, progress: { done, total } };
}

// Such as "4 things to do" with "1 of 5 done". A tail is null when there is nothing to say.
export function sectionHeads({ dependencies, things, priorityCounts }: SectionHeadInput): SectionHeads {
    const openTotal = priorityCounts === null ? null : [...priorityCounts.values()].reduce((sum, count) => sum + count, 0);
    const waiting = dependencies === null ? 0 : waitingCount(dependencies);
    return {
        titles: {
            ...ARC_HOME_TITLES,
            warnings: warningsTitle(things),
        },
        tails: {
            warnings: warningsTail(things),
            dependencies: plainTail(waiting > 0 ? `${waiting} waiting` : null),
            suggested: null,
            priorities: plainTail(openTotal === null ? null : `${openTotal} open`),
        },
    };
}
