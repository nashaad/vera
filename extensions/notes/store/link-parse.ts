import { blocks, type Block } from "../blocks.ts";
import { liftIds } from "../core/ids.ts";
import { parseLinks } from "../core/parse.ts";

export interface ParsedWikiLink {
    readonly title: string;
    readonly blockId: string | null;
    readonly fromId: string | null;
    readonly line: number;
    readonly embed: boolean;
}

export function parseWikiLinks(text: string): ParsedWikiLink[] {
    const sourceBlocks = liftIds(text).ids.some((id) => !id.leftover) ? blocks(text) : [];
    const result: ParsedWikiLink[] = [];
    let line = 0;
    let position = 0;
    let nextBlock = 0;
    let active: Block | undefined;
    let list: Block | undefined;
    for (const link of parseLinks(text)) {
        const prefix = link.embed ? "![[" : "[[";
        if (!text.startsWith(prefix, link.start)) continue;
        while (position < link.start) {
            if (text[position] === "\n") line++;
            position++;
        }
        const match = /^(.*?)(?:#\^([A-Za-z0-9-]+))?$/.exec(link.target);
        if (!match || !match[1] || match[1].includes("#")) continue;
        while (nextBlock < sourceBlocks.length && sourceBlocks[nextBlock]!.start <= line) {
            const block = sourceBlocks[nextBlock++]!;
            if (block.list) list = block;
            else active = block;
        }
        const source = active && line < active.end ? active : list && line < list.end ? list : undefined;
        result.push({ title: match[1], blockId: match[2] ?? null, fromId: source?.id ?? null, line, embed: link.embed });
    }
    return result;
}
