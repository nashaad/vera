import type { HealthFacts } from "./facts.ts";
import type { HealthFinding } from "./types.ts";
import { byteLength, fenced, oneLine } from "./text.ts";

const impactRowLimit = 20;
const fenceOverheadBytes = 60;

interface FactList {
    title: string;
    lines: string[];
}

export interface FactsText {
    text: string;
    leftOut: number;
}

// Each list gets an equal share of what is left, so one long list cannot crowd out the others.
export function factsText(facts: HealthFacts, allowanceBytes: number): FactsText {
    const lists = factLists(facts);
    const shown: string[] = [countsLine(facts)];
    let remaining = allowanceBytes - byteLength(shown[0] ?? "") - fenceOverheadBytes;
    let leftOut = 0;
    lists.forEach((list, index) => {
        const share = Math.max(0, remaining) / (lists.length - index);
        const titleBytes = list.title.length + 30;
        const kept = takeWithin(list.lines, share - titleBytes);
        remaining -= kept.bytes + titleBytes;
        leftOut += list.lines.length - kept.lines.length;
        shown.push(`${list.title} (${kept.lines.length} of ${list.lines.length} shown)`, ...kept.lines);
    });
    return { text: fenced("Recorded facts, counted by code:", shown.join("\n")), leftOut };
}

function takeWithin(lines: string[], shareBytes: number): { lines: string[]; bytes: number } {
    const kept: string[] = [];
    let bytes = 0;
    for (const line of lines) {
        const next = byteLength(line) + 1;
        if (bytes + next > shareBytes) break;
        kept.push(line);
        bytes += next;
    }
    return { lines: kept, bytes };
}

function countsLine(facts: HealthFacts): string {
    const { open, byPriority, inProgress, blocked, queued } = facts.counts;
    const priorities = byPriority.map((count, level) => `${level === 0 ? "unrated" : `P${level}`}=${count}`).join(" ");
    return `counts: open=${open} ${priorities} in_progress=${inProgress} blocked=${blocked} queued=${queued}`;
}

function factLists(facts: HealthFacts): FactList[] {
    const queueFindings = facts.findings.filter(finding => finding.kind === "queueOrder");
    const otherFindings = facts.findings.filter(finding => finding.kind !== "queueOrder");
    return [
        { title: "findings", lines: otherFindings.map(findingLine) },
        { title: "recorded chains (each task waits on the one before it)", lines: facts.chains.map(chain => chain.tasks.join(" -> ")) },
        { title: "waiting on work outside this report", lines: facts.outside.map(row => `${row.id} holds up ${row.waiting.join(", ")}`) },
        { title: "most downstream impact", lines: facts.impact.slice(0, impactRowLimit).map(impactLine) },
        { title: "queue order", lines: queueFindings.map(findingLine) },
        { title: "project totals (projects are hints only)", lines: facts.projects.map(projectLine) },
    ];
}

function impactLine(row: HealthFacts["impact"][number]): string {
    return `${row.id}: ${row.direct} directly and ${row.total} in all wait on it, ${row.urgent} of them P1 or P2`;
}

function projectLine(row: HealthFacts["projects"][number]): string {
    const last = row.lastFinishedAt === null ? "none" : row.lastFinishedAt.slice(0, 10);
    return `${oneLine(row.project, 80)}: open=${row.open} P1or2=${row.urgent} in_progress=${row.inProgress} finished_30d=${row.finishedLast30Days} closed_in_bulk_30d=${row.closedInBulkLast30Days} last_finished=${last}`;
}

function findingLine(finding: HealthFinding): string {
    switch (finding.kind) {
        case "concentration":
            return `concentration: ${finding.prerequisite} is behind ${finding.waiting.length} P1 tasks: ${finding.waiting.join(", ")}`;
        case "inversion":
            return `inversion: ${finding.prerequisite} has lower priority than what waits on it: ${finding.waiting.join(", ")}`;
        case "cycle":
            return `cycle: ${finding.tasks.join(" -> ")} (group of ${finding.groupSize})`;
        case "stuck":
            return `stuck: ${finding.task} waits on ${finding.waitsOn}, which is ${finding.reason}`;
        case "queueOrder":
            return `queue order: ${finding.task} waits on ${finding.prerequisite}, which is ${finding.reason === "queuedLater" ? "queued later" : "not queued"}`;
    }
}
