import type { HealthCounts } from "./facts.ts";
import type { HealthTaskSource } from "./gather.ts";
import type { HealthFinding, HealthOutside, HealthRankedChain } from "./types.ts";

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
    kind: HealthFinding["kind"] | InferredWarningKind | "chain";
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
    // Largest first, at most 50.
    chains: HealthRankedChain[];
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

// A task set aside on Home that is still open.
export interface LaterTask {
    taskId: string;
    title: string;
    until: string | null;
    // Open tasks that depend on it directly and are not set aside themselves, at most 20.
    waiting: string[];
    moreWaiting: number;
}

export interface TaskTitle {
    taskId: string;
    title: string;
}

// "started" is in progress or in review. "dropped" is failed or archived.
export type NamedTaskState = "open" | "started" | "done" | "dropped";

export interface NamedTask extends TaskTitle {
    state: NamedTaskState;
}

// An open task without a priority.
export type UnratedTask = TaskTitle;

export interface SavedHealth {
    report: HealthReport | null;
    marks: HealthMark[];
    later: LaterTask[];
    // Every task with a proposed priority, then the newest 100 others.
    unrated: UnratedTask[];
    // The tasks that the report's warnings, chains, possible links and related tasks name, as they are now.
    tasks: NamedTask[];
    // Suggested tasks that someone can still start: open, not queued, not in progress or in review.
    available: string[];
}

// The default model, which answers an assessment.
export interface HealthAssessor {
    provider: string;
    model: string;
    // In tokens. Null when the model's size is not known.
    contextWindow: number | null;
}

export interface HostSavedHealth extends SavedHealth {
    // Null when no default model is set.
    assessor: HealthAssessor | null;
}

export interface HealthAnswer {
    answer: string;
    provider: string;
    model: string;
}

// What an assessment needs from the host. The host client has all of it.
export interface HealthAssessmentSource extends HealthTaskSource {
    getHealth(): Promise<HostSavedHealth>;
    getEventTail(): Promise<{ sequence: number }>;
    askHealth(evidence: string): Promise<HealthAnswer>;
    saveHealthReport(report: HealthReport): Promise<void>;
}
