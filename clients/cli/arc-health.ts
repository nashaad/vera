import { assessFacts, findingText, gatherHealthInput, priorityLabels, type HealthFacts, type HealthInput, type HealthTaskSource, type PriorityLabels } from "../../packages/arc/src/index.ts";
import { plainField } from "./arc-format.ts";

interface Output { write(text: string): unknown }

export const LIST_LIMIT = 20;

export async function runArcHealth(source: HealthTaskSource, now: Date, json: boolean, output: Output): Promise<void> {
    const input = await gatherHealthInput(source, now);
    const facts = assessFacts(input);
    if (json) {
        output.write(`${JSON.stringify({ assessedAt: input.now, facts })}\n`);
        return;
    }
    output.write(renderHealthText(input, facts));
}

export function renderHealthText(input: HealthInput, facts: HealthFacts): string {
    if (facts.counts.open === 0) return "No open tasks.\n";
    const labels = priorityLabels(input);
    const blocks = [
        summaryBlock(facts),
        warningBlock(facts, labels),
        outsideBlock(facts),
        dependencyBlock(facts),
        possibleBlock(facts),
        projectBlock(facts),
    ].filter((block) => block.length > 0);
    return blocks.map((block) => `${block.join("\n")}\n`).join("\n");
}

function summaryBlock(facts: HealthFacts): string[] {
    const [none = 0, p1 = 0, p2 = 0, p3 = 0, p4 = 0, p5 = 0] = facts.counts.byPriority;
    return [
        `${facts.counts.open} open tasks: ${p1} P1, ${p2} P2, ${p3} P3, ${p4} P4, ${p5} P5, ${none} without a priority.`,
        `${facts.counts.inProgress} in progress, ${facts.counts.blocked} blocked, ${facts.counts.queued} queued.`,
    ];
}

function warningBlock(facts: HealthFacts, labels: PriorityLabels): string[] {
    if (facts.findings.length === 0) return ["No warnings in the recorded links."];
    const lines = facts.findings.map((finding) => plainField(findingText(finding, labels).explanation));
    return ["Warnings", ...capped(lines)];
}

function outsideBlock(facts: HealthFacts): string[] {
    if (facts.outside.length === 0) return [];
    const lines = facts.outside.map((link) => (
        `${idList(link.waiting, ", ")} ${waitVerb(link.waiting)} on ${plainField(link.id)}, a todo or a task in another place.`
    ));
    return ["Waiting on work outside this report", ...capped(lines)];
}

function dependencyBlock(facts: HealthFacts): string[] {
    if (facts.chains.length === 0) return [];
    const lines = facts.chains.map((chain) => idList(chain.tasks, " -> "));
    return ["Dependencies", ...capped(lines)];
}

function possibleBlock(facts: HealthFacts): string[] {
    if (facts.possibleLinks.length === 0) return [];
    const lines = facts.possibleLinks.map((link) => {
        const quote = plainField(link.quote);
        if (link.direction === "waits") return `${plainField(link.task)} may wait on ${plainField(link.waitsOn)}: "${quote}"`;
        return `${plainField(link.task)} and ${plainField(link.waitsOn)}: "${quote}"`;
    });
    return ["Possible dependencies, not recorded", ...capped(lines)];
}

function projectBlock(facts: HealthFacts): string[] {
    if (facts.projects.length === 0) return [];
    const lines = facts.projects.map((project) => (
        `${plainField(project.project)}: ${project.open} open, ${project.finishedLast30Days} finished in 30 days, ${project.closedInBulkLast30Days} closed in bulk`
    ));
    return ["Projects", ...capped(lines)];
}

export function waitVerb(waiting: string[]): string {
    return waiting.length === 1 ? "waits" : "wait";
}

// A line names at most LIST_LIMIT ids, then says how many were left out.
export function idList(ids: string[], separator: string): string {
    const shown = ids.slice(0, LIST_LIMIT).map((id) => plainField(id)).join(separator);
    const left = ids.length - LIST_LIMIT;
    return left > 0 ? `${shown} and ${left} more` : shown;
}

// Each list shows at most LIST_LIMIT lines, then says how many were left out.
export function capped(lines: string[]): string[] {
    const shown = lines.slice(0, LIST_LIMIT).map((line) => `  ${line}`);
    const left = lines.length - LIST_LIMIT;
    return left > 0 ? [...shown, `  and ${left} more`] : shown;
}
