import type { HealthMark, HealthReport, HealthWarning, LaterTask, NamedTask, NamedTaskState } from "../../../../../../packages/arc/src/health/report-types.ts";
import { holdingTasks } from "./home-lists.ts";

export type TodoKind = HealthWarning["kind"] | "holding";

// The first tasks of a chain in work order, and how many more wait behind them.
export interface ChainStrip {
    readonly steps: readonly NamedTask[];
    readonly more: number;
}

export interface TodoCard {
    readonly key: string;
    readonly kind: TodoKind;
    readonly title: string;
    readonly reasons: readonly string[];
    readonly inferred: boolean;
    // The task that "Open task" opens. Null when the finding names no task.
    readonly lead: string | null;
    readonly taskIds: readonly string[];
    readonly moreTasks: number;
    readonly strip: ChainStrip | null;
    // The warnings that "Later" snoozes. Empty for a set-aside task, which offers "Restore".
    readonly warningKeys: readonly string[];
}

export interface DoneItem {
    readonly key: string;
    readonly taskId: string;
    readonly title: string;
}

export interface ThingsToDo {
    readonly cards: readonly TodoCard[];
    readonly done: readonly DoneItem[];
}

export interface SnoozedCard {
    readonly card: TodoCard;
    // Null until someone restores it.
    readonly until: string | null;
}

export interface ThingsToDoInput {
    readonly report: HealthReport;
    readonly marks: readonly HealthMark[];
    readonly later: readonly LaterTask[];
    readonly tasks: ReadonlyMap<string, NamedTask>;
    readonly now: Date;
}

type Tasks = ReadonlyMap<string, NamedTask>;
type WarningState = "open" | "done" | "gone";

// A warning with the task it leads with and whether it is still open, done or gone.
interface Entry {
    readonly warning: HealthWarning;
    readonly lead: string | null;
    readonly state: WarningState;
}

// A snooze holds until its time passes; a null time holds until someone restores it.
export function snoozeHolds(mark: HealthMark, now: Date): boolean {
    if (mark.kind !== "warning") return false;
    return mark.until === null || Date.parse(mark.until) > now.getTime();
}

function heldMarks(marks: readonly HealthMark[], now: Date): Map<string, HealthMark> {
    const held = new Map<string, HealthMark>();
    for (const mark of marks) {
        if (snoozeHolds(mark, now)) held.set(mark.key, mark);
    }
    return held;
}

function stateOf(id: string, tasks: Tasks): NamedTaskState {
    return tasks.get(id)?.state ?? "open";
}

function titleOf(id: string, tasks: Tasks): string {
    return tasks.get(id)?.title ?? id;
}

function isInferred(warning: HealthWarning): boolean {
    return warning.basis === "inferred";
}

function countOf(n: number, one: string, many: string): string {
    return `${n} ${n === 1 ? one : many}`;
}

function uniqueIds(ids: readonly string[]): string[] {
    return [...new Set(ids)];
}

function inferredLead(taskIds: readonly string[], tasks: Tasks): string | null {
    const live = taskIds.find((id) => stateOf(id, tasks) === "open" || stateOf(id, tasks) === "started");
    return live ?? taskIds[0] ?? null;
}

// The task "Open task" opens for a warning. Null when it names none.
function leadOf(warning: HealthWarning, tasks: Tasks): string | null {
    if (isInferred(warning)) return inferredLead(warning.taskIds, tasks);
    if (warning.kind === "stuck") return warning.taskIds[1] ?? null;
    return warning.taskIds[0] ?? null;
}

function inferredState(taskIds: readonly string[], tasks: Tasks): WarningState {
    if (taskIds.length === 0) return "open";
    const states = taskIds.map((id) => stateOf(id, tasks));
    if (states.every((state) => state === "dropped")) return "gone";
    const finished = states.every((state) => state === "done" || state === "dropped");
    return finished && states.includes("done") ? "done" : "open";
}

function warningState(warning: HealthWarning, lead: string | null, tasks: Tasks): WarningState {
    if (isInferred(warning)) return inferredState(warning.taskIds, tasks);
    if (warning.kind === "stuck" || warning.kind === "cycle") {
        if (warning.taskIds.some((id) => stateOf(id, tasks) === "done")) return "done";
        return lead !== null && stateOf(lead, tasks) === "dropped" ? "gone" : "open";
    }
    if (lead === null) return "open";
    const leadState = stateOf(lead, tasks);
    if (leadState === "done") return "done";
    return leadState === "dropped" ? "gone" : "open";
}

function entryOf(warning: HealthWarning, tasks: Tasks): Entry {
    const lead = leadOf(warning, tasks);
    return { warning, lead, state: warningState(warning, lead, tasks) };
}

// Recorded warnings with the same lead share a card. Inferred ones always stand alone.
function mergeLead(entry: Entry): string | null {
    if (isInferred(entry.warning)) return null;
    return entry.lead;
}

// Each group sits where its first entry sat in the report.
function groupEntries(entries: readonly Entry[]): Entry[][] {
    const groups: Entry[][] = [];
    const byLead = new Map<string, Entry[]>();
    for (const entry of entries) {
        const lead = mergeLead(entry);
        if (lead === null) {
            groups.push([entry]);
            continue;
        }
        const existing = byLead.get(lead);
        if (existing !== undefined) {
            existing.push(entry);
            continue;
        }
        const group = [entry];
        byLead.set(lead, group);
        groups.push(group);
    }
    return groups;
}

function chainReason(warning: HealthWarning, lead: string | null, tasks: Tasks): string {
    const waiting = warning.taskIds.length - 1 + warning.moreTasks;
    const count = countOf(waiting, "task waits behind it.", "tasks wait behind it.");
    const started = lead !== null && stateOf(lead, tasks) === "started";
    return started ? `In progress. ${count}` : `Start this first: ${count}`;
}

function reasonsOf(entry: Entry, tasks: Tasks): string[] {
    const { warning, lead } = entry;
    if (warning.kind === "chain") return [chainReason(warning, lead, tasks)];
    return [warning.explanation];
}

function chainStrip(group: readonly Entry[], tasks: Tasks): ChainStrip | null {
    const chain = group.find((entry) => entry.warning.kind === "chain");
    if (chain === undefined) return null;
    const { taskIds, moreTasks } = chain.warning;
    const steps = taskIds.slice(0, 3).map((id) => ({ taskId: id, title: titleOf(id, tasks), state: stateOf(id, tasks) }));
    return { steps, more: Math.max(0, taskIds.length - 3 + moreTasks) };
}

function cardOf(group: readonly Entry[], tasks: Tasks): TodoCard {
    const first = group[0]!;
    const warning = first.warning;
    const lead = first.lead;
    return {
        key: `warning:${warning.key}`,
        kind: group.some((entry) => entry.warning.kind === "chain") ? "chain" : warning.kind,
        title: lead === null ? warning.title : titleOf(lead, tasks),
        reasons: group.flatMap((entry) => reasonsOf(entry, tasks)),
        inferred: isInferred(warning),
        lead,
        taskIds: uniqueIds(group.flatMap((entry) => entry.warning.taskIds)),
        moreTasks: Math.max(...group.map((entry) => entry.warning.moreTasks)),
        strip: chainStrip(group, tasks),
        warningKeys: group.map((entry) => entry.warning.key),
    };
}

function holdingCard(item: LaterTask): TodoCard {
    const waiting = item.waiting.length + item.moreWaiting;
    return {
        key: `holding:${item.taskId}`,
        kind: "holding",
        title: item.title,
        reasons: [`Set aside, and ${countOf(waiting, "open task waits on it.", "open tasks wait on it.")}`],
        inferred: false,
        lead: item.taskId,
        taskIds: [item.taskId, ...item.waiting],
        moreTasks: item.moreWaiting,
        strip: null,
        warningKeys: [],
    };
}

// The task a done warning reports as finished: its lead when that is done, else the first finished task it names.
function doneTaskOf(entry: Entry, tasks: Tasks): string | null {
    if (entry.lead !== null && stateOf(entry.lead, tasks) === "done") return entry.lead;
    return entry.warning.taskIds.find((id) => stateOf(id, tasks) === "done") ?? null;
}

function doneItems(done: readonly Entry[], tasks: Tasks): DoneItem[] {
    const items: DoneItem[] = [];
    const seen = new Set<string>();
    for (const entry of done) {
        const taskId = doneTaskOf(entry, tasks);
        if (taskId === null || seen.has(taskId)) continue;
        seen.add(taskId);
        items.push({ key: `done:${taskId}`, taskId, title: titleOf(taskId, tasks) });
    }
    return items;
}

// An open recorded warning led by a set-aside task is shown inside that task's holding card.
function foldsIntoHolding(entry: Entry, aside: ReadonlySet<string>): boolean {
    return !isInferred(entry.warning) && entry.lead !== null && aside.has(entry.lead);
}

export function thingsToDo({ report, marks, later, tasks, now }: ThingsToDoInput): ThingsToDo {
    const held = heldMarks(marks, now);
    const entries = report.warnings.filter((warning) => !held.has(warning.key)).map((warning) => entryOf(warning, tasks));
    const holding = holdingTasks(later);
    const aside = new Set(holding.map((item) => item.taskId));
    const open = entries.filter((entry) => entry.state === "open" && !foldsIntoHolding(entry, aside));
    const warningCards = groupEntries(open).map((group) => cardOf(group, tasks));
    return {
        cards: [...holding.map(holdingCard), ...warningCards],
        done: doneItems(entries.filter((entry) => entry.state === "done"), tasks),
    };
}

// The latest hold time among grouped snoozes. A null time (held until restored) wins over any date.
function latestUntil(untils: readonly (string | null)[]): string | null {
    let latest: string | null = null;
    for (const until of untils) {
        if (until === null) return null;
        if (latest === null || Date.parse(until) > Date.parse(latest)) latest = until;
    }
    return latest;
}

export function snoozedCards({ report, marks, tasks, now }: Omit<ThingsToDoInput, "later">): SnoozedCard[] {
    const held = heldMarks(marks, now);
    const entries = report.warnings.filter((warning) => held.has(warning.key)).map((warning) => entryOf(warning, tasks));
    return groupEntries(entries).map((group) => ({
        card: { ...cardOf(group, tasks), strip: null },
        until: latestUntil(group.map((entry) => held.get(entry.warning.key)?.until ?? null)),
    }));
}
