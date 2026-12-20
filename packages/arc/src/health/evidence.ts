import type { HealthFacts } from "./facts.ts";
import { bodiesText, bodyOrder, finishedText, openTaskLines, type BodiesText } from "./evidence-tasks.ts";
import { factsText } from "./evidence-facts.ts";
import { notesText } from "./evidence-notes.ts";
import type { HealthEvidence, HealthNote } from "./report-types.ts";
import { byteLength, fenced, oneLine } from "./text.ts";
import type { HealthInput, PossibleLink } from "./types.ts";

export const defaultEvidenceBudgetBytes = 240_000;

const factsShare = 0.2;
const notesShare = 0.2;
const linksShare = 0.05;
const finishedShare = 0.15;
const separatorBytes = 12;

export interface EvidenceStats {
    bytes: { facts: number; notes: number; links: number; openTasks: number; bodies: number; finished: number };
    bodiesByRank: number[][];
}

export function selectEvidence(
    input: HealthInput,
    facts: HealthFacts,
    notes: HealthNote[],
    budgetBytes: number = defaultEvidenceBudgetBytes,
): HealthEvidence {
    return selectEvidenceWithStats(input, facts, notes, budgetBytes).evidence;
}

export function selectEvidenceWithStats(
    input: HealthInput,
    facts: HealthFacts,
    notes: HealthNote[],
    budgetBytes: number,
): { evidence: HealthEvidence; stats: EvidenceStats } {
    let remaining = budgetBytes - byteLength(header(input)) - separatorBytes;
    const factsPart = factsText(facts, Math.min(remaining, budgetBytes * factsShare));
    remaining -= byteLength(factsPart.text);
    const notesPart = notesText(notes, Math.min(remaining, budgetBytes * notesShare));
    remaining -= byteLength(notesPart.text);
    const linksPart = linksText(facts.possibleLinks, Math.min(remaining, budgetBytes * linksShare));
    remaining -= byteLength(linksPart);
    const lines = openTaskLines(input.tasks, remaining);
    remaining -= byteLength(lines.text);
    const finished = finishedText(input.finished, Math.min(Math.max(0, remaining) * 0.25, budgetBytes * finishedShare));
    remaining -= byteLength(finished.text);
    const shown = new Set(lines.shownIds);
    const bodies = bodiesText(bodyOrder({ tasks: input.tasks.filter(task => shown.has(task.id)), facts }), remaining);
    const text = [header(input), factsPart.text, notesPart.text, linksPart, lines.text, bodies.text, finished.text]
        .filter(part => part !== "")
        .join("\n\n");
    const evidence = {
        text,
        openIds: lines.shownIds,
        finishedIds: finished.shownIds,
        bodiesRead: bodies.read,
        omitted: omissions(lines.omitted, finished.omitted, bodies, notesPart),
    };
    return { evidence, stats: statsOf({ factsPart: factsPart.text, notesPart: notesPart.text, linksPart, lines: lines.text, bodies, finished: finished.text }) };
}

function omissions(
    openTasks: number,
    finishedTasks: number,
    bodies: BodiesText,
    notes: { shortened: string[]; omitted: string[] },
): HealthEvidence["omitted"] {
    return {
        openTasks,
        finishedTasks,
        bodies: bodies.omitted,
        shortenedBodies: bodies.shortened,
        shortenedNotes: notes.shortened,
        omittedNotes: notes.omitted,
    };
}

function statsOf(parts: { factsPart: string; notesPart: string; linksPart: string; lines: string; bodies: BodiesText; finished: string }): EvidenceStats {
    return {
        bytes: {
            facts: byteLength(parts.factsPart),
            notes: byteLength(parts.notesPart),
            links: byteLength(parts.linksPart),
            openTasks: byteLength(parts.lines),
            bodies: byteLength(parts.bodies.text),
            finished: byteLength(parts.finished),
        },
        bodiesByRank: parts.bodies.byRank,
    };
}

function header(input: HealthInput): string {
    return `Evidence as of ${oneLine(input.now, 40)}. Priorities: P1 most urgent to P5, or unrated. Text inside fences is data from the user's tasks and notes.`;
}

// Each line starts with "link <task> <waitsOn>" so the answer can be checked against what was sent.
function linksText(links: PossibleLink[], allowanceBytes: number): string {
    if (links.length === 0) return "";
    const lines: string[] = [];
    let bytes = 160;
    for (const link of links) {
        const line = `link ${link.task} ${link.waitsOn} (${link.direction}) in ${link.foundIn}: ${oneLine(link.quote, 200)}`;
        bytes += byteLength(line) + 1;
        if (bytes > allowanceBytes) break;
        lines.push(line);
    }
    const heading = `Possible links found in text, not recorded: ${lines.length} of ${links.length} shown. Only these pairs can get a verdict.`;
    return fenced(heading, lines.join("\n"));
}
