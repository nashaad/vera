import type { HealthMark, HealthReport, HealthStatus, HealthWarning } from "../../packages/arc/src/index.ts";
import { plainField } from "./arc-format.ts";
import { capped, idList, LIST_LIMIT } from "./arc-health.ts";

const STATUS_SENTENCE: Record<HealthStatus, string> = {
    needs_attention: "Needs attention.",
    watch: "Worth watching.",
    clear: "No warnings.",
};

// Text for a saved assessment. Blocks are separated by a blank line, and an empty block is left out.
export function renderSavedReport(report: HealthReport, marks: readonly HealthMark[], changed: boolean): string {
    const snoozed = new Set(marks.filter((mark) => mark.kind === "warning").map((mark) => mark.key));
    const blocks = [
        headerBlock(report),
        changed ? ["Arc has changed since this assessment."] : [],
        warningBlock(report.warnings, snoozed),
        dependencyBlock(report),
        outsideBlock(report),
        possibleBlock(report),
        relatedBlock(report),
        suggestedBlock(report),
        priorityBlock(report),
        leftOutBlock(report),
        notesBlock(report),
    ].filter((block) => block.length > 0);
    return blocks.map((block) => `${block.join("\n")}\n`).join("\n");
}

function headerBlock(report: HealthReport): string[] {
    const sources = report.sources;
    const assessed = `Assessed ${localTime(report.assessedAt)} with ${plainField(report.provider)}/${plainField(report.model)}. ${sources.bodiesRead.length} of ${sources.openTasks} task bodies read.`;
    const verdict = [STATUS_SENTENCE[report.status], plainField(report.summary)].filter((part) => part.length > 0).join(" ");
    return [assessed, verdict];
}

export function localTime(iso: string): string {
    return new Date(iso).toLocaleString("en-US", { dateStyle: "medium", timeStyle: "short" });
}

function warningBlock(warnings: readonly HealthWarning[], snoozed: ReadonlySet<string>): string[] {
    if (warnings.length === 0) return [];
    const visible = warnings.filter((warning) => !snoozed.has(warning.key));
    const hidden = warnings.length - visible.length;
    const snoozedLine = hidden > 0 ? [`${hidden} snoozed.`] : [];
    if (visible.length === 0) return snoozedLine;
    const shown = visible.slice(0, LIST_LIMIT).flatMap(warningLines);
    const left = visible.length - LIST_LIMIT;
    const more = left > 0 ? [`  and ${left} more`] : [];
    return ["Warnings", ...shown, ...more, ...snoozedLine];
}

function warningLines(warning: HealthWarning): string[] {
    const inferred = warning.basis === "inferred" ? " (inferred)" : "";
    return [
        `  ${plainField(warning.title)}`,
        `    ${plainField(warning.explanation)}${inferred}`,
        `    Key: ${plainField(warning.key)}`,
    ];
}

function dependencyBlock(report: HealthReport): string[] {
    if (report.chains.length === 0) return [];
    return ["Dependencies", ...capped(report.chains.map((chain) => idList(chain.tasks, " -> ")))];
}

function outsideBlock(report: HealthReport): string[] {
    if (report.outside.length === 0) return [];
    const lines = report.outside.map((link) => {
        const verb = link.waiting.length === 1 ? "waits" : "wait";
        return `${idList(link.waiting, ", ")} ${verb} on ${plainField(link.id)}, a todo or a task in another place.`;
    });
    return ["Waiting on work outside this report", ...capped(lines)];
}

function possibleBlock(report: HealthReport): string[] {
    if (report.possibleLinks.length === 0) return [];
    const lines = report.possibleLinks.map((link) => {
        const quote = plainField(link.quote);
        const sentence = link.verdict === "waits"
            ? `${plainField(link.task)} may wait on ${plainField(link.waitsOn)}: "${quote}"`
            : `${plainField(link.task)} and ${plainField(link.waitsOn)}: "${quote}"`;
        return link.reason === null ? sentence : `${sentence} (${plainField(link.reason)})`;
    });
    return ["Possible dependencies, not recorded", ...capped(lines)];
}

function relatedBlock(report: HealthReport): string[] {
    if (report.related.length === 0) return [];
    const lines = report.related.map((related) => `${idList(related.taskIds, ", ")}: ${plainField(related.reason)}`);
    return ["Related tasks", ...capped(lines)];
}

function suggestedBlock(report: HealthReport): string[] {
    if (report.suggestions.length === 0) return [];
    const lines = report.suggestions.map((suggestion) => {
        const label = suggestion.taskId === null ? "New" : plainField(suggestion.taskId);
        return `${label}: ${plainField(suggestion.title)}. ${plainField(suggestion.reason)}`;
    });
    return ["Suggested next", ...capped(lines)];
}

function priorityBlock(report: HealthReport): string[] {
    if (report.proposedPriorities.length === 0) return [];
    const lines = report.proposedPriorities.map((proposal) => (
        `${plainField(proposal.taskId)}: P${proposal.priority}. ${plainField(proposal.reason)}`
    ));
    return ["Proposed priorities, not applied", ...capped(lines)];
}

function leftOutBlock(report: HealthReport): string[] {
    const omitted = report.sources.omitted;
    const counts: [number, string, string][] = [
        [omitted.openTasks, "open task left out.", "open tasks left out."],
        [omitted.finishedTasks, "finished task left out.", "finished tasks left out."],
        [omitted.bodies, "task body left out.", "task bodies left out."],
        [omitted.shortenedBodies, "task body shortened.", "task bodies shortened."],
        [omitted.shortenedNotes.length, "note shortened.", "notes shortened."],
        [omitted.omittedNotes.length, "note left out.", "notes left out."],
        [
            report.sources.dropped,
            "part of the answer was refused because it named an unknown task or was malformed.",
            "parts of the answer were refused because they named unknown tasks or were malformed.",
        ],
    ];
    const lines = counts
        .filter(([count]) => count > 0)
        .map(([count, one, many]) => `  ${count} ${count === 1 ? one : many}`);
    return lines.length === 0 ? [] : ["Left out", ...lines];
}

function notesBlock(report: HealthReport): string[] {
    if (report.sources.notes.length === 0) return [];
    return ["Notes read", ...capped(report.sources.notes.map((note) => plainField(note.title)))];
}
