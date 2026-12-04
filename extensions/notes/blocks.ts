import { getDefaults, Lexer } from "marked";
import { diffHunks, lines } from "./core/diff.ts";
import { liftIds } from "./core/ids.ts";

export interface Block {
    start: number;
    end: number;
    markerLine?: number;
    id?: string;
    standalone: boolean;
    list?: boolean;
    item?: boolean;
}

export function blocks(text: string): Block[] {
    const source = lines(text);
    const structural: Block[] = [];
    let lineNumber = 0;
    const normalized = text.replace(/\r\n/g, "\n");
    for (const token of Lexer.lex(normalized, getDefaults())) {
        const start = lineNumber;
        const end = start + lines(token.raw).length;
        if (["code", "table", "list", "blockquote"].includes(token.type)) {
            let last = end;
            while (last > start && !source[last - 1]?.trim()) last--;
            if (last > start) structural.push({ start, end: last, standalone: true, list: token.type === "list" });
        }
        lineNumber += (token.raw.match(/\n/g) ?? []).length;
    }
    const result: Block[] = [];
    const parents = new Map<Block, Block>();
    const structuralByLine = new Map(structural.map((item) => [item.start, item]));
    for (let line = 0; line < source.length;) {
        const block = structuralByLine.get(line);
        if (block) {
            result.push(block);
            if (block.list) {
                for (let index = block.start; index < block.end; index++) {
                    if (!/^[ \t]*(?:[-+*]|\d+[.)])[ \t]+/.test(source[index]!)) continue;
                    let end = index + 1;
                    while (end < block.end && source[end]!.trim()
                        && !/^[ \t]*(?:[-+*]|\d+[.)])[ \t]+/.test(source[end]!)) end++;
                    const item: Block = { start: index, end, standalone: false, item: true };
                    result.push(item);
                    parents.set(item, block);
                }
            }
            line = block.end;
        } else {
            if (source[line]!.trim()) result.push({ start: line, end: line + 1, standalone: false });
            line++;
        }
    }
    const removed = new Set<Block>();
    let next = 0;
    let previous: Block | undefined;
    let active: Block | undefined;
    let list: Block | undefined;
    const advance = (block: Block): void => {
        previous = block;
        if (block.list) list = block;
        else active = block;
    };
    for (const marker of liftIds(text).ids.filter((item) => !item.leftover)) {
        while (next < result.length && result[next]!.start < marker.line) {
            const block = result[next++]!;
            if (!removed.has(block)) advance(block);
        }
        const at: Block[] = [];
        while (next < result.length && result[next]!.start === marker.line) at.push(result[next++]!);
        if (marker.standalone) {
            const markerBlock = at.find((block) => !block.list);
            const parent = previous?.item ? parents.get(previous) : undefined;
            const owner = parent && parent.end <= marker.line ? parent : previous;
            if (markerBlock && owner) {
                owner.markerLine = marker.line;
                owner.id = marker.id;
                owner.standalone = true;
                removed.add(markerBlock);
            }
        }
        for (const block of at) if (!removed.has(block)) advance(block);
        if (!marker.standalone) {
            const owner = active && marker.line < active.end ? active : list && marker.line < list.end ? list : undefined;
            if (owner) { owner.markerLine = marker.line; owner.id = marker.id; }
        }
    }
    return result.filter((block) => !removed.has(block));
}

export function blockAt(items: Block[], line: number): Block | undefined {
    return items.find((item) => item.markerLine === line && item.standalone)
        ?? items.find((item) => !item.list && item.start <= line && line < item.end)
        ?? items.find((item) => item.start <= line && line < item.end);
}

function mapLine(before: string[], after: string[], line: number): number | undefined {
    let target = line;
    for (const hunk of diffHunks(before, after)) {
        if (hunk.start <= line && line < hunk.end) return undefined;
        if (hunk.end <= line) target += hunk.replacement.length - (hunk.end - hunk.start);
    }
    return after[target] === before[line] ? target : undefined;
}

export function mapBlock(before: string, after: string, block: Block): Block | undefined {
    const left = lines(liftIds(before).text);
    const right = lines(liftIds(after).text);
    const first = mapLine(left, right, block.start);
    const last = mapLine(left, right, block.end - 1);
    const reverseFirst = mapLine([...left].reverse(), [...right].reverse(), left.length - block.start - 1);
    const reverseLast = mapLine([...left].reverse(), [...right].reverse(), left.length - block.end);
    if (first === undefined || last === undefined || reverseFirst === undefined || reverseLast === undefined
        || first !== right.length - reverseFirst - 1 || last !== right.length - reverseLast - 1
        || last - first !== block.end - block.start - 1) return undefined;
    for (let i = 0; i < block.end - block.start; i++) if (left[block.start + i] !== right[first + i]) return undefined;
    const target = blockAt(blocks(after), first);
    return target && target.start === first && target.end === last + 1 ? target : undefined;
}

export function blockText(text: string, block: Block): string {
    const source = lines(text);
    return source.slice(block.start, block.markerLine !== undefined && block.standalone ? block.markerLine + 1 : block.end).join("").replace(/\r?\n$/, "");
}

export function addMarker(text: string, block: Block, id: string): string {
    const source = lines(text);
    const newline = text.includes("\r\n") ? "\r\n" : "\n";
    if (!block.standalone) {
        const markerLine = block.item ? block.start : block.end - 1;
        const line = source[markerLine]!;
        const ending = line.endsWith("\r\n") ? "\r\n" : line.endsWith("\n") ? "\n" : "";
        source[markerLine] = `${line.slice(0, line.length - ending.length)} ^${id}${ending}`;
        return source.join("");
    }
    const position = source.slice(0, block.end).join("").length;
    const prefix = text.slice(0, position);
    const suffix = text.slice(position);
    const leading = prefix.endsWith("\n") ? newline : newline + newline;
    const trailing = suffix ? (suffix.startsWith(newline) ? newline : newline + newline) : "";
    return `${prefix}${leading}^${id}${trailing}${suffix}`;
}

export function restoreText(historical: string, head: string, target: Block): string {
    const oldBlocks = blocks(historical);
    const currentBlocks = blocks(head);
    const oldLines = lines(historical);
    const currentLines = lines(head);
    const key = (text: string, block: Block) => blockText(text, block).replace(/\r\n/g, "\n");
    const targetIndex = oldBlocks.findIndex((item) => item.start === target.start && item.item === target.item && item.list === target.list);
    const matchesBlock = (item: Block, old: Block) => item.list === old.list && item.item === old.item
        && key(head, item) === key(historical, old);
    let position: number | undefined;
    let afterNeighbour = false;
    for (let i = targetIndex - 1; i >= 0; i--) {
        const matches = currentBlocks.filter((item) => matchesBlock(item, oldBlocks[i]!));
        if (matches.length === 1) { position = matches[0]!.markerLine !== undefined && matches[0]!.standalone ? matches[0]!.markerLine! + 1 : matches[0]!.end; afterNeighbour = true; break; }
    }
    if (position === undefined) for (let i = targetIndex + 1; i < oldBlocks.length; i++) {
        const matches = currentBlocks.filter((item) => matchesBlock(item, oldBlocks[i]!));
        if (matches.length === 1) { position = matches[0]!.start; break; }
    }
    if (position !== undefined) {
        let line = 0;
        for (const token of Lexer.lex(head.replace(/\r\n/g, "\n"), getDefaults())) {
            const start = line;
            line += (token.raw.match(/\n/g) ?? []).length;
            const end = start + lines(token.raw).length;
            if (token.type === "space" || position <= start || position >= end) continue;
            if (afterNeighbour) {
                position = end;
                while (position > start && !currentLines[position - 1]?.trim()) position--;
            } else position = start;
            break;
        }
    }
    position ??= currentLines.length;
    const newline = head.includes("\r\n") || !head && historical.includes("\r\n") ? "\r\n" : "\n";
    const content = oldLines.slice(target.start, target.standalone && target.markerLine !== undefined ? target.markerLine + 1 : target.end).join("").replace(/\r?\n$/, "");
    const prefix = currentLines.slice(0, position).join("");
    const suffix = currentLines.slice(position).join("");
    const separator = newline + newline;
    const before = !prefix ? "" : prefix.endsWith(newline + newline) ? "" : prefix.endsWith(newline) ? newline : separator;
    const after = !suffix ? (historical.endsWith("\n") ? newline : "") : suffix.startsWith(newline) ? newline : separator;
    return prefix + before + content + after + suffix;
}
