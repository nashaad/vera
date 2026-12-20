import type {
    HealthAssessment,
    HealthEvidence,
    HealthRelated,
    HealthSuggestion,
    InferredWarning,
    InferredWarningKind,
    LinkVerdict,
    ProposedPriority,
} from "./report-types.ts";
import { possibleLinks } from "./mentions.ts";
import { buildGraph } from "./graph.ts";
import { stripControl } from "./text.ts";
import type { HealthInput } from "./types.ts";

export const maxAnswerCharacters = 1_000_000;
const maxWarnings = 8;
const maxSuggestions = 8;
const maxRelated = 12;
const maxIdsPerEntry = 12;
const maxTitle = 120;
const maxLongText = 400;
const warningKinds = new Set<string>(["recurring_failure", "neglected_foundation", "uneven_progress", "objective_gap"]);
const verdicts = new Set<string>(["waits", "reversed", "unrelated"]);

type Json = Record<string, unknown>;

interface Checker {
    openIds: Set<string>;
    knownIds: Set<string>;
    unratedIds: Set<string>;
    sentPairs: Set<string>;
    dropped: number;
}

export function readAssessment(answer: string, evidence: HealthEvidence, input: HealthInput): HealthAssessment {
    const root = parseAnswer(answer);
    const checker = checkerFor(evidence, input);
    const summary = cleanText(root.summary, maxLongText);
    if (summary === "") throw new Error("The answer has no summary.");
    const assessment: HealthAssessment = {
        summary,
        warnings: entriesOf(root.warnings, maxWarnings, checker).flatMap(entry => oneOf(readWarning(entry, checker))),
        links: entriesOf(root.links, Number.POSITIVE_INFINITY, checker).flatMap(entry => oneOf(readLink(entry, checker))),
        related: entriesOf(root.related, maxRelated, checker).flatMap(entry => oneOf(readRelated(entry, checker))),
        suggestions: entriesOf(root.suggestions, maxSuggestions, checker).flatMap(entry => oneOf(readSuggestion(entry, checker))),
        proposedPriorities: priorities(entriesOf(root.proposedPriorities, Number.POSITIVE_INFINITY, checker), checker),
        dropped: 0,
    };
    assessment.dropped = checker.dropped;
    return assessment;
}

function oneOf<T>(entry: T | null): T[] {
    return entry === null ? [] : [entry];
}

function parseAnswer(answer: string): Json {
    if (typeof answer !== "string" || answer.length > maxAnswerCharacters) throw new Error("The answer is missing or too long.");
    let parsed: unknown;
    try {
        parsed = JSON.parse(unfenced(answer));
    } catch {
        throw new Error("The answer is not JSON.");
    }
    if (!isObject(parsed)) throw new Error("The answer is not a JSON object.");
    return parsed;
}

function unfenced(answer: string): string {
    const text = answer.trim();
    const match = /^(`{3,}|~{3,})[^\n`]*\n([\s\S]*?)\n?\1\s*$/.exec(text);
    return match ? (match[2] ?? "") : text;
}

function isObject(value: unknown): value is Json {
    return typeof value === "object" && value !== null && !Array.isArray(value);
}

function read(entry: Json, key: string): unknown {
    return Object.hasOwn(entry, key) ? entry[key] : undefined;
}

function checkerFor(evidence: HealthEvidence, input: HealthInput): Checker {
    const openIds = new Set(evidence.openIds);
    const unratedIds = new Set(input.tasks.filter(task => task.priority === 0 && openIds.has(task.id)).map(task => task.id));
    const sent = sentText(evidence.text);
    const sentPairs = new Set<string>();
    for (const link of possibleLinks(buildGraph(input.tasks))) {
        if (sent.has(pairKey(link.task, link.waitsOn))) sentPairs.add(pairKey(link.task, link.waitsOn));
    }
    return { openIds, knownIds: new Set([...evidence.openIds, ...evidence.finishedIds]), unratedIds, sentPairs, dropped: 0 };
}

function sentText(text: string): Set<string> {
    const pairs = new Set<string>();
    for (const match of text.matchAll(/^link (\S+) (\S+) \(/gm)) pairs.add(pairKey(match[1] ?? "", match[2] ?? ""));
    return pairs;
}

function pairKey(task: string, waitsOn: string): string {
    return JSON.stringify([task, waitsOn]);
}

function cleanText(value: unknown, maxCharacters: number): string {
    if (typeof value !== "string") return "";
    const clean = stripControl(value.slice(0, maxCharacters * 4)).replace(/\s+/g, " ").trim();
    const characters = Array.from(clean);
    if (characters.length <= maxCharacters) return clean;
    return `${characters.slice(0, maxCharacters - 1).join("").trimEnd()}\u2026`;
}

function entriesOf(value: unknown, cap: number, checker: Checker): Json[] {
    if (value === undefined) return [];
    if (!Array.isArray(value)) {
        checker.dropped += 1;
        return [];
    }
    if (value.length > cap) checker.dropped += value.length - cap;
    const entries = value.slice(0, cap);
    return entries.filter((entry): entry is Json => {
        if (isObject(entry)) return true;
        checker.dropped += 1;
        return false;
    });
}

function idsFrom(value: unknown, allowed: Set<string>, checker: Checker): string[] {
    if (!Array.isArray(value)) {
        if (value !== undefined) checker.dropped += 1;
        return [];
    }
    const kept: string[] = [];
    for (const [index, id] of value.entries()) {
        const refused = index >= maxIdsPerEntry || typeof id !== "string" || !allowed.has(id) || kept.includes(id);
        if (refused) checker.dropped += 1;
        else kept.push(id);
    }
    return kept;
}

function refuse<T>(checker: Checker): T | null {
    checker.dropped += 1;
    return null;
}

function readWarning(entry: Json, checker: Checker): InferredWarning | null {
    const kind = read(entry, "kind");
    const title = cleanText(read(entry, "title"), maxTitle);
    const explanation = cleanText(read(entry, "explanation"), maxLongText);
    const taskIds = idsFrom(read(entry, "taskIds"), checker.knownIds, checker);
    if (typeof kind !== "string" || !warningKinds.has(kind) || title === "" || explanation === "" || taskIds.length === 0) return refuse(checker);
    return { kind: kind as InferredWarningKind, title, explanation, taskIds };
}

function readLink(entry: Json, checker: Checker): LinkVerdict | null {
    const task = read(entry, "task");
    const waitsOn = read(entry, "waitsOn");
    const verdict = read(entry, "verdict");
    const reason = cleanText(read(entry, "reason"), maxLongText);
    const sent = typeof task === "string" && typeof waitsOn === "string" && checker.sentPairs.has(pairKey(task, waitsOn));
    if (!sent || typeof verdict !== "string" || !verdicts.has(verdict) || reason === "") return refuse(checker);
    checker.sentPairs.delete(pairKey(task, waitsOn));
    return { task, waitsOn, verdict: verdict as LinkVerdict["verdict"], reason };
}

function readRelated(entry: Json, checker: Checker): HealthRelated | null {
    const taskIds = idsFrom(read(entry, "taskIds"), checker.openIds, checker);
    const reason = cleanText(read(entry, "reason"), maxLongText);
    if (taskIds.length < 2 || reason === "") return refuse(checker);
    return { taskIds, reason };
}

function readSuggestion(entry: Json, checker: Checker): HealthSuggestion | null {
    const taskId = read(entry, "taskId");
    const title = cleanText(read(entry, "title"), maxTitle);
    const reason = cleanText(read(entry, "reason"), maxLongText);
    const covered = taskId === null || (typeof taskId === "string" && checker.openIds.has(taskId));
    if (!covered || title === "" || reason === "") return refuse(checker);
    return { taskId, title, reason };
}

function priorities(entries: Json[], checker: Checker): ProposedPriority[] {
    const proposed: ProposedPriority[] = [];
    for (const entry of entries) {
        const taskId = read(entry, "taskId");
        const priority = read(entry, "priority");
        const reason = cleanText(read(entry, "reason"), maxLongText);
        const rated = typeof taskId !== "string" || !checker.unratedIds.has(taskId);
        const repeated = proposed.some(existing => existing.taskId === taskId);
        const level = typeof priority === "number" && Number.isInteger(priority) && priority >= 1 && priority <= 5;
        if (rated || repeated || !level || reason === "") checker.dropped += 1;
        else proposed.push({ taskId, priority: priority as ProposedPriority["priority"], reason });
    }
    return proposed;
}
