import { Lexer } from "marked";
import { blocks, type Block } from "../blocks.ts";
import { liftIds } from "../core/ids.ts";
import { parseLinks } from "../core/parse.ts";
import { parseWikiTarget, wikiImageTarget } from "../link-target.ts";

export interface ParsedWikiLink {
    readonly title: string;
    readonly blockId: string | null;
    readonly fromId: string | null;
    readonly line: number;
    readonly embed: boolean;
}

export function parseWikiLinks(text: string, onLink?: (link: ParsedWikiLink, blockIdStart: number | null) => void): ParsedWikiLink[] {
    const sourceBlocks = liftIds(text).ids.some((id) => !id.leftover) ? blocks(text) : [];
    const result: ParsedWikiLink[] = [];
    let line = 0;
    let position = 0;
    let nextBlock = 0;
    let active: Block | undefined;
    let list: Block | undefined;
    const masked = text.replace(/\\[\\#\]|]/g, "aa");
    for (const link of parseLinks(masked)) {
        const prefix = link.embed ? "![[" : "[[";
        if (!masked.startsWith(prefix, link.start)
            || !masked.startsWith(`${link.target}]]`, link.start + prefix.length)) continue;
        const token = Lexer.lexInline(masked.slice(link.start).split("\n", 1)[0]!)[0];
        if (token?.type === "link" || token?.type === "image") continue;
        while (position < link.start) {
            if (text[position] === "\n") line++;
            position++;
        }
        const rawTarget = text.slice(link.start + prefix.length, link.start + prefix.length + link.target.length);
        if (link.embed && wikiImageTarget(rawTarget)) continue;
        const target = parseWikiTarget(rawTarget);
        if (!target) continue;
        while (nextBlock < sourceBlocks.length && sourceBlocks[nextBlock]!.start <= line) {
            const block = sourceBlocks[nextBlock++]!;
            if (block.list) list = block;
            else active = block;
        }
        const source = active && line < active.end ? active : list && line < list.end ? list : undefined;
        const parsed = { title: target.title, blockId: target.blockId, fromId: source?.id ?? null, line, embed: link.embed };
        result.push(parsed);
        const blockIdStart = target.blockId === null ? null : link.start + prefix.length + rawTarget.length - target.blockId.length;
        onLink?.(parsed, blockIdStart);
    }
    return result;
}
