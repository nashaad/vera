import { createWalkState, walk, type HealthGraph } from "./graph.ts";
import { findHits, sentences, tokenize, type Hit } from "./mention-scan.ts";
import type { HealthTask, PossibleLink } from "./types.ts";

const maxQuoteLength = 200;
const idShape = /^[a-z][a-z0-9]*-\d+$/;
const waitHeadings = new Set(["depends on", "waits on", "blocked by", "prerequisites"]);

interface Reader {
    graph: HealthGraph;
    found: Map<string, PossibleLink>;
}

interface ListLine {
    checked: boolean;
    text: string;
}

// Only text that names another open task counts. Recorded links and paths are not reported again.
export function possibleLinks(graph: HealthGraph): PossibleLink[] {
    const reader: Reader = { graph, found: new Map() };
    for (const task of graph.tasks) readTask(task, reader);
    const reaches = pathChecker(graph);
    return [...reader.found.values()].filter(link => !isRecorded(link, graph, reaches));
}

function readTask(task: HealthTask, reader: Reader): void {
    readLine(task.title, task, false, reader);
    let openFence: string | null = null;
    let inWaitSection = false;
    for (const line of task.body.split(/\r?\n/)) {
        const trimmed = line.trim();
        if (openFence !== null) {
            if (closesFence(trimmed, openFence)) openFence = null;
            continue;
        }
        openFence = fenceOpenedBy(trimmed);
        if (openFence !== null) continue;
        const heading = /^#{1,6}\s+(.*)$/.exec(trimmed);
        if (heading) {
            inWaitSection = waitHeadings.has((heading[1] ?? "").trim().replace(/:$/, "").trim().toLowerCase());
            continue;
        }
        readLine(line, task, inWaitSection, reader);
    }
}

// A line such as "```bun test```" closes what it opens, so it is a line of text and not a fence.
function fenceOpenedBy(line: string): string | null {
    const match = /^(`{3,})[^`]*$/.exec(line) ?? /^(~{3,})/.exec(line);
    return match?.[1] ?? null;
}

// A fence closes on a line of the same character, at least as long as the one that opened it.
function closesFence(line: string, openFence: string): boolean {
    return line.length >= openFence.length && line === openFence.charAt(0).repeat(line.length);
}

function readLine(line: string, owner: HealthTask, inWaitSection: boolean, reader: Reader): void {
    const item = parseListItem(line);
    if (item?.checked) return;
    const text = item ? item.text : line;
    const subject = inWaitSection ? owner.id : subjectFor(item, text, owner, reader.graph);
    if (subject === null) return;
    for (const sentence of sentences(text)) {
        const tokens = tokenize(sentence);
        const isId = (word: string): boolean => reader.graph.lookup.has(word) && word !== subject;
        const hits = inWaitSection
            ? [{ reversed: false, direction: "waits" as const, targets: tokens.filter(token => isId(token.text)) }]
            : findHits(sentence, tokens, isId);
        for (const hit of hits) recordHit(hit, sentence, subject, owner, reader);
    }
}

function recordHit(hit: Hit, sentence: string, subject: string, owner: HealthTask, reader: Reader): void {
    for (const target of hit.targets) {
        const link = hit.reversed
            ? { task: target.text, waitsOn: subject }
            : { task: subject, waitsOn: target.text };
        if (link.task === link.waitsOn) continue;
        const quote = quoteAround(sentence, target.start);
        record(reader, { ...link, direction: hit.direction, quote, foundIn: owner.id });
    }
}

// A list item that starts with a task id is about that task. Under a waits heading, items name prerequisites instead.
// An id that is not open is skipped.
function subjectFor(item: ListLine | null, text: string, owner: HealthTask, graph: HealthGraph): string | null {
    if (!item) return owner.id;
    const lead = tokenize(text)[0];
    if (!lead || lead.start !== 0) return owner.id;
    if (graph.lookup.has(lead.text)) return lead.text;
    return idShape.test(lead.text) ? null : owner.id;
}

function parseListItem(line: string): ListLine | null {
    const match = /^\s*(?:[-*+]|\d+[.)])\s+(.*)$/.exec(line);
    if (!match) return null;
    const rest = match[1] ?? "";
    const box = /^\[( |x|X)\]\s*/.exec(rest);
    if (!box) return { checked: false, text: rest };
    return { checked: box[1] !== " ", text: rest.slice(box[0].length) };
}

function record(reader: Reader, link: PossibleLink): void {
    const key = `${link.task}\n${link.waitsOn}`;
    const prior = reader.found.get(key);
    if (!prior) {
        reader.found.set(key, link);
    } else if (prior.direction === "unclear" && link.direction === "waits") {
        reader.found.set(key, link);
    }
}

// The sentence when it is short, otherwise a window of up to 200 characters around the id.
function quoteAround(sentence: string, start: number): string {
    if (sentence.length <= maxQuoteLength) return collapse(sentence);
    const from = Math.max(0, start - 100);
    return collapse(sentence.slice(from, from + maxQuoteLength));
}

function collapse(text: string): string {
    return text.replace(/\s+/g, " ").trim();
}

function pathChecker(graph: HealthGraph): (from: number, to: number) => boolean {
    const state = createWalkState(graph.ids.length);
    const cache = new Map<number, Uint8Array>();
    return (from, to) => {
        let reached = cache.get(from);
        if (!reached) {
            reached = new Uint8Array(graph.ids.length);
            const marks = reached;
            walk(graph.prerequisites, from, state, node => {
                marks[node] = 1;
            });
            cache.set(from, reached);
        }
        return reached[to] === 1;
    };
}

function isRecorded(link: PossibleLink, graph: HealthGraph, reaches: (from: number, to: number) => boolean): boolean {
    const task = graph.lookup.get(link.task);
    const waitsOn = graph.lookup.get(link.waitsOn);
    if (task === undefined || waitsOn === undefined) return true;
    if ((graph.prerequisites[task] ?? []).includes(waitsOn)) return true;
    if ((graph.prerequisites[waitsOn] ?? []).includes(task)) return true;
    return reaches(task, waitsOn);
}

