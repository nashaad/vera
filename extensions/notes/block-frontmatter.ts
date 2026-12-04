import { NotesRefusal } from "./store/refusal.ts";

export const BLOCK_ALIASES_KEY = "vera-block-aliases";
export const DELETED_BLOCKS_KEY = "vera-deleted-blocks";
export const LINK_INDEX_EXPORT_MESSAGE = "Notes is still indexing links. Try exporting this note again in a moment.";

type ReservedKey = typeof BLOCK_ALIASES_KEY | typeof DELETED_BLOCKS_KEY;

export interface BlockAlias {
    id: string;
    target: string;
}

export interface DeletedBlock {
    id: string;
    rev: number | null;
}

export interface BlockMetadata {
    aliases: readonly BlockAlias[];
    deleted: readonly DeletedBlock[];
}

export interface ImportedBlockMetadata {
    text: string;
    metadata: BlockMetadata;
    malformed: readonly ReservedKey[];
}

interface Line {
    start: number;
    end: number;
    content: string;
}

interface Frontmatter {
    lines: Line[];
    close: number;
    bodyStart: number;
    newline: string;
}

function frontmatter(text: string): Frontmatter | undefined {
    const offset = text.startsWith("\uFEFF") ? 1 : 0;
    const opening = /^---(\r\n|\r|\n)/.exec(text.slice(offset));
    if (!opening) return undefined;
    const lines: Line[] = [];
    let start = offset + opening[0].length;
    while (start <= text.length) {
        const lf = text.indexOf("\n", start);
        const cr = text.indexOf("\r", start);
        const next = lf < 0 ? cr : cr < 0 ? lf : Math.min(lf, cr);
        const end = next < 0 ? text.length : next + (text[next] === "\r" && text[next + 1] === "\n" ? 2 : 1);
        const content = text.slice(start, next < 0 ? end : next);
        if (content === "---") return { lines, close: start, bodyStart: end, newline: opening[1]! };
        if (start === text.length) break;
        lines.push({ start, end, content });
        if (next < 0) break;
        start = end;
    }
    return undefined;
}

export function blockMetadataBodyStart(text: string): number {
    return frontmatter(text)?.bodyStart ?? 0;
}

function keyOf(line: string): ReservedKey | undefined {
    for (const key of [BLOCK_ALIASES_KEY, DELETED_BLOCKS_KEY] as const) {
        if (new RegExp(`^(?:${key}|"${key}"|'${key}')\\s*:`).test(line)) return key;
    }
    return undefined;
}

function parseValues(line: string, key: ReservedKey): string[] | undefined {
    const prefix = new RegExp(`^${key}\\s*:\\s*`).exec(line);
    if (!prefix) return undefined;
    try {
        const value: unknown = JSON.parse(line.slice(prefix[0].length));
        return Array.isArray(value) && value.every((item) => typeof item === "string") ? value : undefined;
    } catch {
        return undefined;
    }
}

export function extractBlockMetadata(
    text: string,
    options: { preserve?: readonly ("aliases" | "deleted")[] } = {},
): ImportedBlockMetadata {
    const front = frontmatter(text);
    const metadata: { aliases: BlockAlias[]; deleted: DeletedBlock[] } = { aliases: [], deleted: [] };
    if (!front) return { text, metadata, malformed: [] };
    const malformed: ReservedKey[] = [];
    const removals: Line[] = [];
    for (const key of [BLOCK_ALIASES_KEY, DELETED_BLOCKS_KEY] as const) {
        const matches = front.lines.filter((line) => keyOf(line.content) === key);
        if (matches.length === 0) continue;
        if (matches.length !== 1) {
            malformed.push(key);
            continue;
        }
        const values = parseValues(matches[0]!.content, key);
        if (!values) {
            malformed.push(key);
            continue;
        }
        if (key === BLOCK_ALIASES_KEY) {
            const parsed = values.map((value) => /^([A-Za-z0-9-]+) = ([A-Za-z0-9-]+)$/.exec(value));
            if (parsed.some((value) => !value)) {
                malformed.push(key);
                continue;
            }
            metadata.aliases = parsed.map((value) => ({ id: value![1]!, target: value![2]! }));
        } else {
            const parsed = values.map((value) => /^([A-Za-z0-9-]+)(?: rev ([1-9][0-9]*))?$/.exec(value));
            if (parsed.some((value) => !value || (value[2] !== undefined && !Number.isSafeInteger(Number(value[2]))))) {
                malformed.push(key);
                continue;
            }
            metadata.deleted = parsed.map((value) => ({ id: value![1]!, rev: value![2] === undefined ? null : Number(value![2]) }));
        }
        const field = key === BLOCK_ALIASES_KEY ? "aliases" : "deleted";
        if (options.preserve?.includes(field)) {
            metadata[field] = [];
        } else {
            removals.push(matches[0]!);
        }
    }
    let result = text;
    for (const line of removals.sort((a, b) => b.start - a.start)) {
        result = result.slice(0, line.start) + result.slice(line.end);
    }
    return { text: result, metadata, malformed };
}

export function insertBlockMetadata(text: string, metadata: BlockMetadata): string {
    const front = frontmatter(text);
    const keys = new Set(front?.lines.map((line) => keyOf(line.content)).filter(Boolean));
    const lines: string[] = [];
    if (metadata.aliases.length) {
        if (keys.has(BLOCK_ALIASES_KEY)) throw new NotesRefusal(`Conflicting frontmatter key: ${BLOCK_ALIASES_KEY}`, 409);
        const values = metadata.aliases.map(({ id, target }) => {
            if (!/^[A-Za-z0-9-]+$/.test(id) || !/^[A-Za-z0-9-]+$/.test(target)) throw new Error("Invalid block alias");
            return `${id} = ${target}`;
        }).sort();
        lines.push(`${BLOCK_ALIASES_KEY}: ${JSON.stringify(values)}`);
    }
    if (metadata.deleted.length) {
        if (keys.has(DELETED_BLOCKS_KEY)) throw new NotesRefusal(`Conflicting frontmatter key: ${DELETED_BLOCKS_KEY}`, 409);
        const values = metadata.deleted.map(({ id, rev }) => {
            if (!/^[A-Za-z0-9-]+$/.test(id) || (rev !== null && (!Number.isSafeInteger(rev) || rev <= 0))) throw new Error("Invalid deleted block");
            return rev === null ? id : `${id} rev ${rev}`;
        }).sort();
        lines.push(`${DELETED_BLOCKS_KEY}: ${JSON.stringify(values)}`);
    }
    if (!lines.length) return text;
    if (front) return text.slice(0, front.close) + lines.join(front.newline) + front.newline + text.slice(front.close);
    const offset = text.startsWith("\uFEFF") ? 1 : 0;
    const newline = text.includes("\r\n") ? "\r\n" : text.includes("\r") && !text.includes("\n") ? "\r" : "\n";
    return text.slice(0, offset) + `---${newline}` + lines.join(newline) + `${newline}---${newline}` + text.slice(offset);
}
