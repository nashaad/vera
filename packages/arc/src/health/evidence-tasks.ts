import type { HealthFacts } from "./facts.ts";
import { isUrgent, priorityRank } from "./graph.ts";
import { bulkCloses } from "./projects.ts";
import type { HealthFinished, HealthTask } from "./types.ts";
import { byteLength, cutAtBoundary, fenced, oneLine } from "./text.ts";

const noProject = "No project";
const noEpic = "No epic";
const impactBodyLimit = 20;

// Per-body cap by reading rank. The gist of an ordinary task is in its first lines.
const bodyCapByRank = [4000, 4000, 4000, 3000, 3000, 3000, 600];

function compare(a: string, b: string): number {
    return a < b ? -1 : a > b ? 1 : 0;
}

function urgencyOrder(a: HealthTask, b: HealthTask): number {
    return priorityRank(a.priority) - priorityRank(b.priority) || compare(b.updatedAt, a.updatedAt) || compare(a.id, b.id);
}

export interface OpenLines {
    text: string;
    shownIds: string[];
    omitted: number;
}

// Keeps the most urgent, then the most recent, as many as fit.
export function openTaskLines(tasks: HealthTask[], allowanceBytes: number): OpenLines {
    const ranked = [...tasks].sort(urgencyOrder);
    let low = 0;
    let high = ranked.length;
    while (low < high) {
        const middle = Math.ceil((low + high) / 2);
        if (byteLength(renderLines(ranked.slice(0, middle), ranked.length)) <= allowanceBytes) low = middle;
        else high = middle - 1;
    }
    const kept = ranked.slice(0, low);
    return { text: renderLines(kept, ranked.length), shownIds: kept.map(task => task.id), omitted: ranked.length - kept.length };
}

function renderLines(kept: HealthTask[], total: number): string {
    const heading = `Open tasks: ${kept.length} of ${total} listed. Format: id, priority, status, queue position, title.`;
    return fenced(heading, groupedLines(kept).join("\n"));
}

function groupedLines(tasks: HealthTask[]): string[] {
    const groups = Map.groupBy(tasks, task => `${oneLine(task.project ?? noProject, 80)}\u0000${oneLine(task.epic ?? noEpic, 80)}`);
    const keys = [...groups.keys()].sort(compareGroups);
    return keys.flatMap(key => {
        const [project, epic] = key.split("\u0000");
        const members = (groups.get(key) ?? []).sort(urgencyOrder);
        return [`[project: ${project} | epic: ${epic}]`, ...members.map(taskLine)];
    });
}

function compareGroups(a: string, b: string): number {
    const [projectA = "", epicA = ""] = a.split("\u0000");
    const [projectB = "", epicB = ""] = b.split("\u0000");
    const lastA = projectA === noProject ? 1 : 0;
    const lastB = projectB === noProject ? 1 : 0;
    return lastA - lastB || compare(projectA, projectB) || compare(epicA, epicB);
}

function taskLine(task: HealthTask): string {
    const priority = task.priority === 0 ? "unrated" : `P${task.priority}`;
    const queue = task.queuePosition === null ? "" : ` q${task.queuePosition}`;
    const titleOnly = task.body.trim() === "" ? " [title only]" : "";
    return `${oneLine(task.id, 60)} ${priority} ${task.status}${queue} | ${oneLine(task.title, 200)}${titleOnly}`;
}

export interface BodyPlanInput {
    tasks: HealthTask[];
    facts: HealthFacts;
}

// Order in which bodies are read: urgent, in progress, queued, named by a finding or link, unrated, high impact, then the rest.
export function bodyOrder({ tasks, facts }: BodyPlanInput): { task: HealthTask; rank: number }[] {
    const named = namedIds(facts);
    const highImpact = new Set(facts.impact.slice(0, impactBodyLimit).map(row => row.id));
    const rankOf = (task: HealthTask): number => {
        if (isUrgent(task.priority)) return 0;
        if (task.status === "in_progress") return 1;
        if (task.queuePosition !== null) return 2;
        if (named.has(task.id)) return 3;
        if (task.priority === 0) return 4;
        if (highImpact.has(task.id)) return 5;
        return 6;
    };
    return tasks
        .map(task => ({ task, rank: rankOf(task) }))
        .sort((a, b) => a.rank - b.rank || urgencyOrder(a.task, b.task));
}

function namedIds(facts: HealthFacts): Set<string> {
    const ids = new Set<string>();
    for (const finding of facts.findings) {
        if (finding.kind === "concentration" || finding.kind === "inversion") {
            ids.add(finding.prerequisite);
            finding.waiting.forEach(id => ids.add(id));
        }
        if (finding.kind === "cycle") finding.tasks.forEach(id => ids.add(id));
        if (finding.kind === "stuck") ids.add(finding.task).add(finding.waitsOn);
        if (finding.kind === "queueOrder") ids.add(finding.task).add(finding.prerequisite);
    }
    for (const chain of facts.chains) chain.tasks.forEach(id => ids.add(id));
    for (const link of facts.possibleLinks) ids.add(link.task).add(link.waitsOn);
    return ids;
}

export interface BodiesText {
    text: string;
    read: string[];
    whole: number;
    shortened: number;
    omitted: number;
    byRank: number[][];
}

export function bodiesText(order: { task: HealthTask; rank: number }[], allowanceBytes: number): BodiesText {
    const blocks: string[] = [];
    const read: string[] = [];
    const byRank = [0, 1, 2, 3, 4, 5, 6].map(() => [0, 0, 0]);
    let remaining = allowanceBytes - byteLength(bodiesHeading(order.length, order.length));
    let shortened = 0;
    let omitted = 0;
    for (const { task, rank } of order) {
        if (task.body.trim() === "") continue;
        const cap = bodyCapByRank[rank] ?? 600;
        const room = Math.min(cap, remaining - byteLength(bodyLabel(task)) - 20);
        const cut = room < 200 && byteLength(task.body) > room ? null : cutAtBoundary(task.body, room);
        if (cut === null) {
            omitted += 1;
            byRank[rank]![2]! += 1;
            continue;
        }
        const block = fenced(bodyLabel(task), cut.text);
        remaining -= byteLength(block) + 2;
        blocks.push(block);
        read.push(task.id);
        if (cut.shortened) shortened += 1;
        byRank[rank]![cut.shortened ? 1 : 0]! += 1;
    }
    const text = blocks.length === 0 ? "" : `${bodiesHeading(read.length, omitted)}${blocks.join("\n\n")}`;
    return { text, read, whole: read.length - shortened, shortened, omitted, byRank };
}

function bodiesHeading(sent: number, notSent: number): string {
    return `Task bodies, most needed first: ${sent} sent, ${notSent} not sent. A task without a body here is known by its title only.\n\n`;
}

function bodyLabel(task: HealthTask): string {
    return `Body of ${oneLine(task.id, 60)}:`;
}

export interface FinishedText {
    text: string;
    shownIds: string[];
    omitted: number;
}

// Bulk closes are not progress: they are counted per project and not listed.
export function finishedText(finished: HealthFinished[], allowanceBytes: number): FinishedText {
    const bulk = bulkCloses(finished);
    const single = finished
        .filter(entry => !bulk.has(entry))
        .sort((a, b) => compare(b.finishedAt, a.finishedAt) || compare(a.id, b.id));
    const bulkLines = bulkCountLines(finished.filter(entry => bulk.has(entry)));
    const lines: string[] = [];
    let bytes = bulkLines.reduce((sum, line) => sum + byteLength(line) + 1, 0) + 200;
    for (const entry of single) {
        const line = finishedLine(entry);
        bytes += byteLength(line) + 1;
        if (bytes > allowanceBytes) break;
        lines.push(line);
    }
    const heading = `Finished tasks, newest first: ${lines.length} of ${single.length} listed.`;
    const body = [...lines, ...bulkLines].join("\n");
    return {
        text: body === "" ? "" : fenced(heading, body),
        shownIds: single.slice(0, lines.length).map(entry => entry.id),
        omitted: single.length - lines.length,
    };
}

function finishedLine(entry: HealthFinished): string {
    return `${oneLine(entry.id, 60)} ${entry.finishedAt.slice(0, 10)} ${oneLine(entry.project ?? noProject, 60)} | ${oneLine(entry.title, 160)}`;
}

function bulkCountLines(bulk: HealthFinished[]): string[] {
    const counts = new Map<string, number>();
    for (const entry of bulk) {
        const project = oneLine(entry.project ?? noProject, 60);
        counts.set(project, (counts.get(project) ?? 0) + 1);
    }
    return [...counts].sort(([a], [b]) => compare(a, b)).map(([project, count]) => `${project}: ${count} tasks closed in bulk, which is not progress`);
}
