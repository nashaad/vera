import type { HealthCounts } from "./facts.ts";
import type { HealthChain, HealthFinding, HealthOutside } from "./types.ts";

export interface HealthNote {
    id: string;
    title: string;
    text: string;
}

export interface HealthOmitted {
    openTasks: number;
    finishedTasks: number;
    bodies: number;
    shortenedBodies: number;
    shortenedNotes: string[];
    omittedNotes: string[];
}

export interface HealthEvidence {
    text: string;
    openIds: string[];
    finishedIds: string[];
    // Open tasks whose body is in the text, whole or shortened.
    bodiesRead: string[];
    omitted: HealthOmitted;
}

export type InferredWarningKind = "recurring_failure" | "neglected_foundation" | "uneven_progress" | "objective_gap";

export interface InferredWarning {
    kind: InferredWarningKind;
    title: string;
    explanation: string;
    taskIds: string[];
}

export interface HealthRelated {
    taskIds: string[];
    reason: string;
}

export interface HealthSuggestion {
    // Null for a need that no task covers.
    taskId: string | null;
    title: string;
    reason: string;
}

export interface ProposedPriority {
    taskId: string;
    priority: 1 | 2 | 3 | 4 | 5;
    reason: string;
}

export interface LinkVerdict {
    task: string;
    waitsOn: string;
    verdict: "waits" | "reversed" | "unrelated";
    reason: string;
}

// The checked answer of one assessment call.
export interface HealthAssessment {
    summary: string;
    warnings: InferredWarning[];
    links: LinkVerdict[];
    related: HealthRelated[];
    suggestions: HealthSuggestion[];
    proposedPriorities: ProposedPriority[];
    // Entries and ids the checks refused.
    dropped: number;
}

export type HealthStatus = "needs_attention" | "watch" | "clear";

export interface HealthWarning {
    // Stays the same while the kind and the set of tasks stay the same.
    key: string;
    kind: HealthFinding["kind"] | InferredWarningKind;
    basis: "recorded" | "inferred";
    title: string;
    explanation: string;
    taskIds: string[];
    // Tasks beyond the ones listed in `taskIds`.
    moreTasks: number;
}

export interface ReportedLink {
    task: string;
    waitsOn: string;
    quote: string;
    verdict: "waits" | "unclear";
    reason: string | null;
}

export interface HealthSources {
    openTasks: number;
    finishedTasks: number;
    bodiesRead: string[];
    omitted: HealthOmitted;
    notes: { id: string; title: string }[];
    // Arc's last event when the tasks were read. A later event means the report may be out of date.
    eventSequence: number;
    dropped: number;
}

export interface HealthReport {
    assessedAt: string;
    provider: string;
    model: string;
    status: HealthStatus;
    summary: string;
    counts: HealthCounts;
    warnings: HealthWarning[];
    chains: HealthChain[];
    outside: HealthOutside[];
    possibleLinks: ReportedLink[];
    related: HealthRelated[];
    suggestions: HealthSuggestion[];
    proposedPriorities: ProposedPriority[];
    sources: HealthSources;
}

export interface HealthMark {
    // "warning" hides one warning by its key. "task" sets one task aside on Home by its short id.
    kind: "warning" | "task";
    key: string;
    // Null until someone restores it.
    until: string | null;
    createdAt: string;
}

export interface HealthMarkInput {
    kind: HealthMark["kind"];
    key: string;
    until: string | null;
}

export interface SavedHealth {
    report: HealthReport | null;
    marks: HealthMark[];
}
