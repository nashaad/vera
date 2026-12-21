import { createHash } from "node:crypto";
import type { HealthFacts } from "./facts.ts";
import { chainText, findingText, priorityLabels, type PriorityLabels } from "./finding-text.ts";
import type {
    HealthAssessment,
    HealthEvidence,
    HealthNote,
    HealthReport,
    HealthSources,
    HealthStatus,
    HealthWarning,
    LinkVerdict,
    ReportedLink,
} from "./report-types.ts";
import type { HealthFinding, HealthInput, HealthRankedChain, HealthTask, PossibleLink } from "./types.ts";

const MAX_TASK_IDS = 20;
const MAX_POSSIBLE_LINKS = 50;
const KEY_HEX_LENGTH = 16;
const ATTENTION_KINDS = new Set<HealthFinding["kind"]>(["cycle", "stuck", "inversion"]);

export interface ComposeInput {
    input: HealthInput;
    facts: HealthFacts;
    evidence: HealthEvidence;
    notes: HealthNote[];
    assessment: HealthAssessment;
    answeredBy: { provider: string; model: string };
    eventSequence: number;
}

export function composeReport(parts: ComposeInput): HealthReport {
    const labels = priorityLabels(parts.input);
    const recorded = recordedWarnings(parts.facts, labels);
    const inferred = inferredWarnings(parts.assessment);
    const warnings = dedupeByKey([...recorded, ...chainWarnings(parts), ...inferred]);
    return {
        assessedAt: parts.input.now,
        provider: parts.answeredBy.provider,
        model: parts.answeredBy.model,
        status: statusOf(parts.facts.findings, dedupeByKey([...recorded, ...inferred])),
        summary: parts.assessment.summary,
        counts: parts.facts.counts,
        warnings,
        chains: parts.facts.rankedChains,
        outside: parts.facts.outside,
        possibleLinks: reportedLinks(parts.facts.possibleLinks, parts.assessment.links),
        related: parts.assessment.related,
        suggestions: parts.assessment.suggestions,
        proposedPriorities: parts.assessment.proposedPriorities,
        sources: sourcesOf(parts),
    };
}

export function warningKey(kind: string, taskIds: string[]): string {
    const digest = createHash("sha256").update(JSON.stringify([...taskIds].sort())).digest("hex");
    return `${kind}:${digest.slice(0, KEY_HEX_LENGTH)}`;
}

// The largest chain whose start has nothing unfinished of its own to wait on. Only that one is recorded.
function chainWarnings(parts: ComposeInput): HealthWarning[] {
    const chain = startableChain(parts.facts.rankedChains, parts.input.tasks);
    if (chain === undefined) return [];
    const first = chain.tasks[0] ?? "";
    const named = [...chain.tasks, ...chain.others];
    const text = chainText(first, chain.waiting);
    return [{
        // Keyed by its start alone, so a snooze holds when the chain grows or shrinks.
        key: warningKey("chain", [first]),
        kind: "chain",
        basis: "recorded",
        title: text.title,
        explanation: text.explanation,
        taskIds: named.slice(0, MAX_TASK_IDS),
        moreTasks: chain.waiting + 1 - Math.min(named.length, MAX_TASK_IDS),
    }];
}

function startableChain(chains: HealthRankedChain[], tasks: HealthTask[]): HealthRankedChain | undefined {
    return chains.find(chain => hasNothingUnfinished(chain.tasks[0] ?? "", tasks));
}

function hasNothingUnfinished(id: string, tasks: HealthTask[]): boolean {
    const task = tasks.find(candidate => candidate.id === id);
    return task !== undefined && task.waitsOn.every(link => link.status === "done");
}

function recordedWarnings(facts: HealthFacts, labels: PriorityLabels): HealthWarning[] {
    return facts.findings.map(finding => recordedWarning(finding, labels));
}

function recordedWarning(finding: HealthFinding, labels: PriorityLabels): HealthWarning {
    const named = namedTasks(finding);
    const text = findingText(finding, labels);
    return {
        key: warningKey(finding.kind, named),
        kind: finding.kind,
        basis: "recorded",
        title: text.title,
        explanation: text.explanation,
        taskIds: named.slice(0, MAX_TASK_IDS),
        moreTasks: Math.max(0, named.length - MAX_TASK_IDS),
    };
}

// The prerequisite comes first, so a long list keeps the task that holds the rest up.
function namedTasks(finding: HealthFinding): string[] {
    if (finding.kind === "concentration" || finding.kind === "inversion") return [finding.prerequisite, ...finding.waiting];
    if (finding.kind === "cycle") return finding.tasks;
    if (finding.kind === "stuck") return [finding.waitsOn, finding.task];
    return [finding.prerequisite, finding.task];
}

function inferredWarnings(assessment: HealthAssessment): HealthWarning[] {
    return assessment.warnings.map(warning => ({
        key: warningKey(warning.kind, warning.taskIds),
        kind: warning.kind,
        basis: "inferred",
        title: warning.title,
        explanation: warning.explanation,
        taskIds: warning.taskIds,
        moreTasks: 0,
    }));
}

function dedupeByKey(warnings: HealthWarning[]): HealthWarning[] {
    const seen = new Set<string>();
    return warnings.filter(warning => {
        if (seen.has(warning.key)) return false;
        seen.add(warning.key);
        return true;
    });
}

function statusOf(findings: HealthFinding[], warnings: HealthWarning[]): HealthStatus {
    if (findings.some(finding => ATTENTION_KINDS.has(finding.kind))) return "needs_attention";
    return warnings.length > 0 ? "watch" : "clear";
}

function reportedLinks(possible: PossibleLink[], verdicts: LinkVerdict[]): ReportedLink[] {
    const byPair = new Map(verdicts.map(verdict => [pairKey(verdict.task, verdict.waitsOn), verdict]));
    const seen = new Set<string>();
    const links: ReportedLink[] = [];
    for (const link of possible) {
        if (links.length >= MAX_POSSIBLE_LINKS) break;
        const reported = reportedLink(link, byPair.get(pairKey(link.task, link.waitsOn)));
        if (reported === null) continue;
        const key = pairKey(reported.task, reported.waitsOn);
        if (seen.has(key)) continue;
        seen.add(key);
        links.push(reported);
    }
    return links;
}

function reportedLink(link: PossibleLink, verdict: LinkVerdict | undefined): ReportedLink | null {
    if (verdict === undefined) {
        return { task: link.task, waitsOn: link.waitsOn, quote: link.quote, verdict: link.direction, reason: null };
    }
    if (verdict.verdict === "unrelated") return null;
    if (verdict.verdict === "reversed") {
        return { task: link.waitsOn, waitsOn: link.task, quote: link.quote, verdict: "waits", reason: verdict.reason };
    }
    return { task: link.task, waitsOn: link.waitsOn, quote: link.quote, verdict: "waits", reason: verdict.reason };
}

function pairKey(task: string, waitsOn: string): string {
    return JSON.stringify([task, waitsOn]);
}

function sourcesOf({ input, evidence, notes, assessment, eventSequence }: ComposeInput): HealthSources {
    const left = new Set(evidence.omitted.omittedNotes);
    return {
        openTasks: input.tasks.length,
        finishedTasks: input.finished.length,
        bodiesRead: evidence.bodiesRead,
        omitted: evidence.omitted,
        notes: notes.filter(note => !left.has(note.id)).map(note => ({ id: note.id, title: note.title })),
        eventSequence,
        dropped: assessment.dropped,
    };
}
