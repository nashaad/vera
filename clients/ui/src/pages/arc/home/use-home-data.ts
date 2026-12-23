import { useCallback, useEffect, useMemo } from "react";

import type { HostSavedHealth } from "../../../../../../packages/arc/src/health/report-types.ts";
import { readRecordedDependencies, type RecordedDependencies } from "../../../../../../packages/arc/src/health/recorded.ts";
import type { TaskGroupCount, TaskListOptions } from "../../../../../../packages/arc/src/types.ts";
import type { DesktopBridge } from "../../../protocol/bridge.ts";
import { createArcSourceRequest } from "../arc-source-operations.ts";
import { sameArcError, useArcList } from "../live-controls.tsx";
import { ArcPageController, type ArcPage, type ArcPageVisibility } from "../page-controller.ts";
import type { HighPriorityCounts, PriorityCounts } from "./section-props.ts";

export interface HomeSnapshot {
    readonly saved: HostSavedHealth;
    readonly priorityCounts: PriorityCounts;
    readonly highPriority: HighPriorityCounts;
    // The newest event the store has, so the page can tell when the report is older than the tasks.
    readonly eventSequence: number;
    // Null when the page did not ask for them.
    readonly dependencies: RecordedDependencies | null;
}

export interface HomeDataOptions {
    // Reads every open task, once for each change in Arc.
    readonly readDependencies: boolean;
}

export interface HomeData {
    readonly snapshot: HomeSnapshot | null;
    readonly error: unknown;
    readonly loading: boolean;
    refresh(): void;
}

type ArcRequest = ReturnType<typeof createArcSourceRequest>;

const HIGH_PRIORITIES = new Set([1, 2]);

// Tasks with no priority are counted under 0.
export function priorityCountsOf(groups: readonly TaskGroupCount[]): PriorityCounts {
    const counts = new Map<number, number>();
    for (const group of groups) {
        const priority = group.key === null || group.key === "" ? 0 : Number(group.key);
        counts.set(priority, (counts.get(priority) ?? 0) + group.count);
    }
    return counts;
}

// Keeps only the P1 and P2 groups. P0 is excluded even though maxPriority includes it.
export function highPriorityTotal(groups: readonly TaskGroupCount[]): number {
    return groups
        .filter((group) => HIGH_PRIORITIES.has(Number(group.key)))
        .reduce((sum, group) => sum + group.count, 0);
}

function sameSnapshot(left: HomeSnapshot, right: HomeSnapshot): boolean {
    return JSON.stringify(left.saved) === JSON.stringify(right.saved)
        && left.eventSequence === right.eventSequence
        && left.dependencies === right.dependencies
        && JSON.stringify(left.highPriority) === JSON.stringify(right.highPriority)
        && JSON.stringify([...left.priorityCounts]) === JSON.stringify([...right.priorityCounts]);
}

export function sameHomePage(left: ArcPage<HomeSnapshot>, right: ArcPage<HomeSnapshot>): boolean {
    return left.items.length === right.items.length
        && left.items.every((item, index) => sameSnapshot(item, right.items[index]!))
        && left.nextCursor === right.nextCursor;
}

type DependencyReader = (eventSequence: number, signal: AbortSignal) => Promise<RecordedDependencies>;

// Keeps the last answer and reads the tasks again only after Arc has recorded a new event.
function createDependencyReader(request: ArcRequest): DependencyReader {
    let last: { readonly eventSequence: number; readonly found: RecordedDependencies } | null = null;
    return async (eventSequence, signal) => {
        if (last?.eventSequence === eventSequence) return last.found;
        const found = await readRecordedDependencies({
            listTaskDetails: (options) => request("list_task_details", { options }, { signal }),
        });
        last = { eventSequence, found };
        return found;
    };
}

// Counts come from the host in one read. The source's own priority count pages through every open task.
async function readHome(request: ArcRequest, readDependencies: DependencyReader | null, signal: AbortSignal): Promise<ArcPage<HomeSnapshot>> {
    const saved: HostSavedHealth = await request("get_health", {}, { signal });
    const tail = await request("get_event_tail", {}, { signal });
    const counts = await request("count_tasks", { options: { openOnly: true }, groupBy: "priority" }, { signal });
    const highPriority = await readHighPriorityCounts(request, highPriorityTotal(counts.groups), signal);
    const snapshot: HomeSnapshot = {
        saved,
        priorityCounts: priorityCountsOf(counts.groups),
        highPriority,
        eventSequence: tail.sequence,
        dependencies: readDependencies === null ? null : await readDependencies(tail.sequence, signal),
    };
    return { items: [snapshot], nextCursor: null };
}

// The drafts and the in-progress tasks among the open P1 and P2 ones. Each read groups by priority so P0 can be dropped.
async function readHighPriorityCounts(request: ArcRequest, open: number, signal: AbortSignal): Promise<HighPriorityCounts> {
    const countWhere = async (options: TaskListOptions): Promise<number> => {
        const counts = await request("count_tasks", { options, groupBy: "priority" }, { signal });
        return highPriorityTotal(counts.groups);
    };
    return {
        open,
        drafts: await countWhere({ openOnly: true, maxPriority: 2, status: "draft" }),
        inProgress: await countWhere({ openOnly: true, maxPriority: 2, status: "in_progress" }),
    };
}

// Polls while the page and window are visible, as the task lists do. A failed read keeps the last snapshot.
export function useHomeData(bridge: Pick<DesktopBridge, "arc">, visibility: ArcPageVisibility, { readDependencies }: HomeDataOptions): HomeData {
    const controller = useMemo(() => {
        const request = createArcSourceRequest(bridge);
        const dependencies = readDependencies ? createDependencyReader(request) : null;
        return new ArcPageController<HomeSnapshot, null>({
            query: null,
            limit: 1,
            visibility,
            samePage: sameHomePage,
            sameError: sameArcError,
            fetch: ({ signal }) => readHome(request, dependencies, signal),
        });
    }, [bridge, visibility, readDependencies]);
    const state = useArcList(controller, true);
    const refresh = useCallback(() => controller.refreshNow(), [controller]);
    useEffect(() => {
        document.addEventListener("arc-record-closed", refresh);
        return () => document.removeEventListener("arc-record-closed", refresh);
    }, [refresh]);
    return {
        snapshot: state.page?.items[0] ?? null,
        error: state.error,
        loading: state.loading,
        refresh,
    };
}
