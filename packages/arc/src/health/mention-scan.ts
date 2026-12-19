import type { LinkDirection } from "./types.ts";

export interface Token {
    text: string;
    lower: string;
    start: number;
    end: number;
}

export interface Hit {
    reversed: boolean;
    direction: LinkDirection;
    targets: Token[];
}

interface Phrase {
    words: string[];
    direction: LinkDirection;
    // "blocks X" means X waits on this task.
    reversed: boolean;
}

const waits = (...words: string[]): Phrase => ({ words, direction: "waits", reversed: false });
const releases = (...words: string[]): Phrase => ({ words, direction: "waits", reversed: true });
// These words order two things without saying that one task waits on the other.
const orders = (...words: string[]): Phrase => ({ words, direction: "unclear", reversed: false });

// Longer phrases come first so "blocked until" is read as one phrase, not as "until".
const phrases: Phrase[] = [
    waits("waits", "on"),
    waits("waits", "for"),
    waits("waiting", "on"),
    waits("waiting", "for"),
    waits("depends", "on"),
    waits("depend", "on"),
    waits("dependent", "on"),
    waits("blocked", "by"),
    waits("blocked", "on"),
    waits("blocked", "until"),
    releases("unblocks"),
    releases("blocks"),
    orders("wait", "on"),
    orders("wait", "for"),
    orders("after"),
    orders("before"),
    orders("once"),
    orders("until"),
    orders("follows"),
];

const maxIdDistance = 40;
const clauseBreak = /[)\]}:]/;
// The colon of a label, as in "Depends on: X" or "**Blocked by:** X".
const labelColon = /^\**:\**/;
const negations = new Set(["not", "never", "longer", "nothing", "none", "without"]);

const sentenceEnds = new Set([".", "!", "?", ";"]);

export function sentences(line: string): string[] {
    const result: string[] = [];
    let start = 0;
    for (let i = 0; i < line.length; i++) {
        if (!sentenceEnds.has(line[i] ?? "")) continue;
        result.push(line.slice(start, i + 1));
        start = i + 1;
    }
    if (start < line.length) result.push(line.slice(start));
    return result;
}

// An apostrophe joins letters only, so "doesn't" is one word and "mbp-1's" still names mbp-1.
function isWordAt(text: string, index: number): boolean {
    const ch = text[index] ?? "";
    if (ch === "'" || ch === "’") return isLetter(text[index - 1]) && isLetter(text[index + 1]);
    return /^[A-Za-z0-9_-]$/.test(ch);
}

function isLetter(ch: string | undefined): boolean {
    return ch !== undefined && /^[A-Za-z]$/.test(ch);
}

export function tokenize(text: string): Token[] {
    const tokens: Token[] = [];
    let start = -1;
    for (let i = 0; i <= text.length; i++) {
        const inWord = isWordAt(text, i);
        if (inWord && start < 0) {
            start = i;
        } else if (!inWord && start >= 0) {
            const word = text.slice(start, i);
            tokens.push({ text: word, lower: word.toLowerCase().replace("’", "'"), start, end: i });
            start = -1;
        }
    }
    return tokens;
}

// Reads one sentence. `isId` says whether a word is a task id of another open task.
export function findHits(text: string, tokens: Token[], isId: (word: string) => boolean): Hit[] {
    const hits: Hit[] = [];
    let index = 0;
    while (index < tokens.length) {
        const phrase = phraseAt(tokens, index);
        if (!phrase) {
            index += 1;
            continue;
        }
        const first = index;
        index += phrase.words.length;
        const last = tokens[index - 1];
        if (!last) break;
        if (phrase.direction === "waits" && isNegated(tokens, first)) continue;
        const from = phrase.direction === "waits" ? skipLabelColon(text, last.end) : last.end;
        const targets = targetsAfter(text, tokens, index, from, isId);
        if (targets.length > 0) hits.push({ reversed: phrase.reversed, direction: phrase.direction, targets });
    }
    return hits;
}

function skipLabelColon(text: string, offset: number): number {
    const label = labelColon.exec(text.slice(offset, offset + 5));
    return offset + (label?.[0].length ?? 0);
}

// "does not depend on" and "without waiting on" give nothing.
function isNegated(tokens: Token[], first: number): boolean {
    return tokens.slice(Math.max(0, first - 3), first).some(isNegation);
}

function isNegation(token: Token): boolean {
    return negations.has(token.lower) || token.lower.endsWith("n't");
}

function phraseAt(tokens: Token[], index: number): Phrase | null {
    for (const phrase of phrases) {
        if (phrase.words.every((word, offset) => tokens[index + offset]?.lower === word)) return phrase;
    }
    return null;
}

function targetsAfter(
    text: string,
    tokens: Token[],
    from: number,
    afterOffset: number,
    isId: (word: string) => boolean,
): Token[] {
    const first = firstIdAfter(text, tokens, from, afterOffset, isId);
    if (first < 0) return [];
    const found: Token[] = [tokens[first] as Token];
    let cursor = first;
    for (;;) {
        let next = cursor + 1;
        const connector = tokens[next];
        if (connector && (connector.lower === "and" || connector.lower === "or")) next += 1;
        const candidate = tokens[next];
        const previous = tokens[cursor];
        if (!candidate || !previous || !isId(candidate.text)) break;
        if (!joinedBy(text.slice(previous.end, candidate.start))) break;
        found.push(candidate);
        cursor = next;
    }
    return found;
}

// A closing bracket or colon ends the clause, so an id behind one does not belong to the waiting word.
function firstIdAfter(
    text: string,
    tokens: Token[],
    from: number,
    afterOffset: number,
    isId: (word: string) => boolean,
): number {
    let previousEnd = afterOffset;
    for (let j = from; j < tokens.length; j++) {
        const token = tokens[j];
        if (!token || token.start - afterOffset > maxIdDistance) return -1;
        if (clauseBreak.test(text.slice(previousEnd, token.start))) return -1;
        if (isId(token.text)) return j;
        if (phraseAt(tokens, j) || token.lower === "nothing" || token.lower === "none") return -1;
        previousEnd = token.end;
    }
    return -1;
}

// Only commas, "and" and "or" may sit between ids in one list, and something must join them.
function joinedBy(gap: string): boolean {
    const words = gap.toLowerCase().replace(/,/g, " ").split(/\s+/).filter(word => word !== "");
    const hasComma = gap.includes(",");
    return words.every(word => word === "and" || word === "or") && (hasComma || words.length > 0);
}
