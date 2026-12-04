import { getDefaults, Lexer } from "marked";
import type { Token } from "marked";

export interface Heading {
    level: number;
    text: string;
    start: number;
}

export interface NoteLink {
    target: string;
    embed: boolean;
    start: number;
}

export interface ReparseFailure {
    kind: "structural_line" | "unbalanced_fence" | "duplicate_id";
    line?: number;
    text?: string;
    id?: string;
    count?: number;
    allowed?: number;
}

interface ScannedLine {
    text: string;
    start: number;
    number: number;
    fence: boolean;
    inside: boolean;
    setext?: { level: number; title?: string };
}

function scan(text: string): { lines: ScannedLine[]; balanced: boolean } {
    const lines: ScannedLine[] = [];
    let offset = 0;
    let fence: { char: string; length: number } | undefined;
    for (const raw of text.match(/[^\n]*(?:\n|$)/g) ?? []) {
        if (!raw) continue;
        const line = raw.replace(/\r?\n$/, "");
        const match = /^( {0,3})(`{3,}|~{3,})(.*)$/.exec(line);
        const inside = fence !== undefined;
        let delimiter = false;
        if (match) {
            const marker = match[2]!;
            if (!fence && (marker[0] !== "`" || !match[3]!.includes("`"))) {
                fence = { char: marker[0]!, length: marker.length };
                delimiter = true;
            } else if (fence && marker[0] === fence.char && marker.length >= fence.length && /^\s*$/.test(match[3]!)) {
                fence = undefined;
                delimiter = true;
            }
        }
        lines.push({ text: line, start: offset, number: lines.length + 1, fence: delimiter, inside });
        offset += raw.length;
    }
    for (let index = 1; index < lines.length; index++) {
        const underline = lines[index]!;
        const match = /^ {0,3}(=+|-+)[ \t]*$/.exec(underline.text);
        if (!match || underline.inside || underline.fence) continue;
        let first = index - 1;
        const canBeTitle = (line: ScannedLine) => !line.inside && !line.fence && !line.setext
            && line.text.trim() !== "" && !/^(?: {4}|\t| {0,3}(?:#{1,6}(?:[ \t]|$)|>|[-+*][ \t]|\d+[.)][ \t]))/.test(line.text);
        if (!canBeTitle(lines[first]!)) continue;
        while (first > 0 && canBeTitle(lines[first - 1]!)) first--;
        const level = match[1]![0] === "=" ? 1 : 2;
        const title = lines.slice(first, index).map((line) => line.text.trim()).join("\n");
        for (let part = first; part <= index; part++) lines[part]!.setext = { level };
        lines[first]!.setext = { level, title };
    }
    return { lines, balanced: fence === undefined };
}

function heading(line: ScannedLine): Heading | undefined {
    if (line.inside || line.fence) return undefined;
    if (line.setext?.title !== undefined) return { level: line.setext.level, text: line.setext.title, start: line.start };
    const match = /^ {0,3}(#{1,6})(?:[ \t]+|$)(.*)$/.exec(line.text);
    if (!match) return undefined;
    return { level: match[1]!.length, text: match[2]!.replace(/[ \t]+#+[ \t]*$/, "").trim(), start: line.start };
}

export function parseHeadings(text: string): Heading[] {
    return scan(text).lines.flatMap((line) => {
        const found = heading(line);
        return found ? [found] : [];
    });
}

export function readSection(text: string, name: string): string | undefined {
    const headings = parseHeadings(text);
    const index = headings.findIndex((item) => item.text === name);
    if (index < 0) return undefined;
    const selected = headings[index]!;
    const next = headings.slice(index + 1).find((item) => item.level <= selected.level);
    return text.slice(selected.start, next?.start ?? text.length);
}

export function parseLinks(text: string): NoteLink[] {
    const links: NoteLink[] = [];
    for (const line of scan(text).lines) {
        if (line.inside || line.fence) continue;
        const visit = (tokens: Token[], source: string, start: number) => {
            let cursor = 0;
            for (const token of tokens) {
                const position = source.indexOf(token.raw, cursor);
                if (position < 0) continue;
                cursor = position + token.raw.length;
                const absolute = start + position;
                if ((token.type === "link" || token.type === "image") && typeof token.href === "string") {
                    links.push({ target: token.href, embed: token.type === "image", start: absolute });
                } else if (token.type === "text") {
                    for (const match of token.raw.matchAll(/(!?)\[\[([^\]\n]+)\]\]/g)) {
                        const index = absolute - line.start + match.index!;
                        let slashes = 0;
                        for (let i = index - 1; i >= 0 && line.text[i] === "\\"; i--) slashes++;
                        if (slashes % 2 === 0) {
                            links.push({ target: match[2]!, embed: match[1] === "!", start: absolute + match.index! });
                        }
                    }
                } else if (token.type !== "codespan" && "tokens" in token && Array.isArray(token.tokens)) {
                    visit(token.tokens, token.raw, absolute);
                }
            }
        };
        visit(Lexer.lexInline(line.text, getDefaults()), line.text, line.start);
    }
    return links.sort((a, b) => a.start - b.start);
}

function idOnLine(line: ScannedLine): string | undefined {
    if (line.inside || line.fence) return undefined;
    const match = /(?:^|[ \t])\^([A-Za-z0-9-]+)$/.exec(line.text);
    if (!match) return undefined;
    const caret = line.text.length - match[1]!.length - 1;
    const before = line.text.slice(0, caret);
    const ticks = before.match(/`+/g) ?? [];
    let open = 0;
    for (const tick of ticks) {
        if (!open) open = tick.length;
        else if (open === tick.length) open = 0;
    }
    return open ? undefined : match[1];
}

function structural(line: ScannedLine): boolean {
    if (line.fence) return true;
    if (line.inside) return false;
    return line.setext !== undefined || heading(line) !== undefined || /^[ \t]*(?:[-+*]|\d+[.)])[ \t]+/.test(line.text)
        || /^ {0,3}>[ \t]*\[![^\]]+\]/.test(line.text)
        || /^[ \t]*\^[A-Za-z0-9-]+$/.test(line.text);
}

export function checkMergeReparse(result: string, head: string, incoming: string): ReparseFailure[] {
    const output = scan(result);
    const left = scan(head);
    const right = scan(incoming);
    const known = new Set([...left.lines, ...right.lines].map((line) => line.text));
    const failures: ReparseFailure[] = [];
    for (const line of output.lines) {
        if (structural(line) && !known.has(line.text)) {
            failures.push({ kind: "structural_line", line: line.number, text: line.text });
        }
    }
    if (left.balanced && right.balanced && !output.balanced) {
        failures.push({ kind: "unbalanced_fence" });
    }
    const counts = (lines: ScannedLine[]): Map<string, number> => {
        const found = new Map<string, number>();
        for (let index = 0; index < lines.length; index++) {
            const line = lines[index]!;
            if (/^[ \t]*\^[A-Za-z0-9-]+$/.test(line.text)) {
                const before = lines[index - 1];
                const after = lines[index + 1];
                if (!before || before.text.trim() !== "" || (after && after.text.trim() !== "")) continue;
            }
            const id = idOnLine(line);
            if (id) found.set(id, (found.get(id) ?? 0) + 1);
        }
        return found;
    };
    const resultIds = counts(output.lines);
    const headIds = counts(left.lines);
    const incomingIds = counts(right.lines);
    for (const [id, count] of resultIds) {
        const allowed = Math.max(headIds.get(id) ?? 0, incomingIds.get(id) ?? 0);
        if (count > allowed) failures.push({ kind: "duplicate_id", id, count, allowed });
    }
    return failures;
}
