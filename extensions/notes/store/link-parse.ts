import { blocks, type Block } from "../blocks.ts";
import { liftIds } from "../core/ids.ts";
import { parseLinks, type NoteLink } from "../core/parse.ts";
import { parseWikiTarget, wikiImageTarget } from "../link-target.ts";
import { decodeTablePipes, encodeTablePipes } from "@corvines/markdown-editor/table";
import { WikiMarkdownLine } from "./wiki-markdown.ts";
import { wikiTableCells, type WikiTableCell } from "./wiki-table-cells.ts";

export interface ParsedWikiLink {
    readonly title: string;
    readonly blockId: string | null;
    readonly fromId: string | null;
    readonly line: number;
    readonly embed: boolean;
}

// Where the raw title text sits in the note, so a rename can replace it in place.
export interface TitleSpan {
    readonly start: number;
    readonly end: number;
    readonly inTableCell: boolean;
}

export function parseWikiLinks(text: string, onLink?: (link: ParsedWikiLink, blockIdStart: number | null, title: TitleSpan) => void): ParsedWikiLink[] {
    const sourceBlocks = liftIds(text).ids.some((id) => !id.leftover) ? blocks(text) : [];
    const result: ParsedWikiLink[] = [];
    let line = 0;
    let lineStart = 0;
    let position = 0;
    let markdown: WikiMarkdownLine | null | undefined;
    let nextBlock = 0;
    let active: Block | undefined;
    let list: Block | undefined;
    const masked = text.replace(/\\[\\#\]|]/g, "aa");
    const links = parseLinks(masked);
    let cells: Generator<WikiTableCell> | undefined;
    let cell: WikiTableCell | undefined;
    for (let index = 0; index < links.length; index++) {
        const link = links[index]!;
        while (position < link.start) {
            if (text[position] === "\n") {
                line++;
                lineStart = position + 1;
                markdown = undefined;
            }
            position++;
        }
        const prefix = link.embed ? "![[" : "[[";
        if (!masked.startsWith(prefix, link.start)
            || !masked.startsWith(`${link.target}]]`, link.start + prefix.length)) continue;
        if (link.target.includes("]")) continue;
        const after = link.start + prefix.length + link.target.length + 2;
        if (masked[after] === "(") {
            if (markdown === undefined) {
                const end = masked.indexOf("\n", link.start);
                const source = masked.slice(lineStart, end < 0 ? undefined : end);
                markdown = source.includes(")") ? new WikiMarkdownLine(source) : null;
            }
            if (markdown?.matches(link.start - lineStart, link.target, link.embed)) continue;
        }
        const rawTarget = text.slice(link.start + prefix.length, link.start + prefix.length + link.target.length);
        const hasPipe = rawTarget.includes("|");
        if (hasPipe) {
            if (!cells) {
                cells = wikiTableCells(text, tableCandidates(text, masked, links, index));
                cell = cells.next().value;
            }
            while (cell && cell.to <= link.start) cell = cells!.next().value;
        }
        const inTableCell = hasPipe && cell !== undefined && cell.from <= link.start && after <= cell.to;
        const decodedTarget = inTableCell ? decodeTablePipes(rawTarget) : rawTarget;
        if (link.embed && wikiImageTarget(decodedTarget)) continue;
        const target = parseWikiTarget(decodedTarget);
        if (!target) continue;
        while (nextBlock < sourceBlocks.length && sourceBlocks[nextBlock]!.start <= line) {
            const block = sourceBlocks[nextBlock++]!;
            if (block.list) list = block;
            else active = block;
        }
        const source = active && line < active.end ? active : list && line < list.end ? list : undefined;
        const titleStart = link.start + prefix.length;
        const titleEnd = titleStart + (inTableCell ? encodeTablePipes(decodedTarget.slice(0, target.titleEnd)).length : target.titleEnd);
        const parsed = { title: target.title, blockId: target.blockId, fromId: source?.id ?? null, line, embed: link.embed };
        result.push(parsed);
        const targetPrefix = target.blockIdStart === null ? null : decodedTarget.slice(0, target.blockIdStart);
        const blockIdStart = targetPrefix === null ? null
            : link.start + prefix.length + (inTableCell ? encodeTablePipes(targetPrefix).length : targetPrefix.length);
        onLink?.(parsed, blockIdStart, { start: titleStart, end: titleEnd, inTableCell });
    }
    return result;
}

function* tableCandidates(text: string, masked: string, links: readonly NoteLink[], start: number): Generator<WikiTableCell> {
    for (let index = start; index < links.length; index++) {
        const link = links[index]!;
        const prefix = link.embed ? "![[" : "[[";
        const targetFrom = link.start + prefix.length;
        const targetTo = targetFrom + link.target.length;
        if (!masked.startsWith(prefix, link.start) || !masked.startsWith(`${link.target}]]`, targetFrom)) continue;
        if (text.slice(targetFrom, targetTo).includes("|")) yield { from: link.start, to: targetTo + 2 };
    }
}
