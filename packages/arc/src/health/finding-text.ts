import type { HealthFinding, HealthInput } from "./types.ts";

export interface FindingText {
    title: string;
    explanation: string;
}

export type PriorityLabels = Map<string, string>;

const LIST_LIMIT = 20;

export function priorityLabels(input: HealthInput): PriorityLabels {
    const labels: PriorityLabels = new Map();
    for (const task of input.tasks) labels.set(task.id, task.priority > 0 ? `P${task.priority}` : "no priority");
    return labels;
}

// The largest chain: its start holds up `waiting` tasks, directly or through another task.
export function chainText(first: string, waiting: number): FindingText {
    return {
        title: `${first} holds up ${waiting} tasks`,
        explanation: `${waiting} tasks wait behind ${first}, directly or through another task.`,
    };
}

export function findingText(finding: HealthFinding, labels: PriorityLabels): FindingText {
    return { title: findingTitle(finding), explanation: findingExplanation(finding, labels) };
}

function findingTitle(finding: HealthFinding): string {
    if (finding.kind === "concentration") return `${finding.prerequisite} holds up ${finding.waiting.length} P1 tasks`;
    if (finding.kind === "inversion") return `${finding.prerequisite} is less urgent than what waits on it`;
    if (finding.kind === "cycle") return `${finding.groupSize} tasks wait on each other`;
    if (finding.kind === "stuck") return `${finding.task} waits on ${finding.reason === "failed" ? "failed" : "archived"} work`;
    return `${finding.task} is queued before what it waits on`;
}

function findingExplanation(finding: HealthFinding, labels: PriorityLabels): string {
    if (finding.kind === "concentration") {
        return `${finding.prerequisite} (${labelOf(labels, finding.prerequisite)}) holds up ${finding.waiting.length} P1 tasks: ${idList(finding.waiting, ", ")}`;
    }
    if (finding.kind === "inversion") {
        return `${idList(finding.waiting, ", ")} ${waitVerb(finding.waiting)} on ${finding.prerequisite} (${labelOf(labels, finding.prerequisite)}), which is less urgent.`;
    }
    if (finding.kind === "stuck") {
        return `${finding.task} waits on ${finding.waitsOn}, which is ${finding.reason}.`;
    }
    if (finding.kind === "queueOrder") {
        if (finding.reason === "notQueued") {
            return `${finding.task} is queued, but ${finding.prerequisite}, which it waits on, is not.`;
        }
        return `${finding.task} is queued before ${finding.prerequisite}, which it waits on.`;
    }
    const loop = [...finding.tasks, finding.tasks[0]!];
    return `${idList(loop, " -> ")} is a cycle, in a tangled group of ${finding.groupSize} tasks.`;
}

function labelOf(labels: PriorityLabels, id: string): string {
    return labels.get(id) ?? "no priority";
}

function waitVerb(waiting: string[]): string {
    return waiting.length === 1 ? "waits" : "wait";
}

function idList(ids: string[], separator: string): string {
    const shown = ids.slice(0, LIST_LIMIT).join(separator);
    const left = ids.length - LIST_LIMIT;
    return left > 0 ? `${shown} and ${left} more` : shown;
}
