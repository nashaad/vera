import { readdir, realpath, stat } from "node:fs/promises";
import { join, resolve } from "node:path";

import {
    isSessionImportProvenance,
    type SessionImportTool,
} from "./session-import-provenance.ts";
import { realToolCall } from "../tools/on-demand.ts";

export type SessionSearchKind =
    | "user_message"
    | "agent_message"
    | "tool_command"
    | "file_edit";

export type SessionSearchFilter = "messages" | "tools" | "files";

export interface SessionSearchQuery {
    readonly query: string;
    readonly kind?: SessionSearchFilter;
    readonly workspace?: string;
    readonly session_id?: string;
}

export interface SessionSearchHit {
    readonly kind: SessionSearchKind;
    readonly snippet: string;
    readonly entry_id: string | null;
}

export interface SessionSearchResult {
    readonly session_id: string;
    readonly session_path: string;
    readonly title: string;
    readonly workspace: string;
    readonly updated_at: string;
    readonly imported_tool?: SessionImportTool;
    readonly hits: readonly SessionSearchHit[];
}

export interface SessionSearchResults {
    readonly results: readonly SessionSearchResult[];
    readonly truncated: boolean;
}

export const MAX_SEARCH_RESULTS = 20;
export const MAX_HITS_PER_SESSION = 3;
export const MAX_HITS_IN_ONE_SESSION = 50;
export const MAX_SNIPPET_LENGTH = 96;
const MAX_LINE_BYTES = 512 * 1_024;
const SNIPPET_LEAD = 24;

export const NO_SEARCH_RESULTS: SessionSearchResults = Object.freeze({
    results: Object.freeze([]) as readonly SessionSearchResult[],
    truncated: false,
});

export interface SessionSearchOptions {
    readonly maxResults?: number;
    readonly maxHitsPerSession?: number;
    readonly sessionPath?: string;
    readonly includePaths?: readonly string[];
    readonly excludePaths?: readonly string[];
    readonly includeUnindexedPath?: (path: string) => boolean;
}

export interface SearchFileRank {
    readonly updatedAt: string;
    readonly order: number;
}

export interface RankedSessionSearchResult {
    readonly result: SessionSearchResult;
    readonly rank: SearchFileRank;
}

export interface SessionSearchShard {
    readonly results: readonly RankedSessionSearchResult[];
    readonly truncated: boolean;
    readonly lastFile?: SearchFileRank;
}

export async function searchSessions(
    sessionDirectory: string,
    query: SessionSearchQuery,
    options: SessionSearchOptions = {},
): Promise<SessionSearchResults> {
    const shard = await searchSessionShard(sessionDirectory, query, options);
    return { results: shard.results.map((entry) => entry.result), truncated: shard.truncated };
}

export async function searchSessionShard(
    sessionDirectory: string,
    query: SessionSearchQuery,
    options: SessionSearchOptions = {},
): Promise<SessionSearchShard> {
    const needle = query.query.trim().toLowerCase();
    if (needle.length === 0) return { results: [], truncated: false };
    const maxResults = options.maxResults ?? MAX_SEARCH_RESULTS;
    const maxHits = options.maxHitsPerSession
        ?? (query.session_id === undefined
            ? MAX_HITS_PER_SESSION
            : MAX_HITS_IN_ONE_SESSION);

    const sessionPath = query.session_id === undefined
        ? undefined
        : options.sessionPath;
    let names: readonly string[] = [];
    if (sessionPath === undefined) {
        try {
            names = await readdir(sessionDirectory);
        } catch {
            return { results: [], truncated: false };
        }
    }

    const paths = sessionPath === undefined
        ? names
            .map((name, order) => ({ name, order }))
            .filter(({ name }) => name.endsWith(".jsonl"))
            .filter(({ name }) => query.session_id === undefined
                || name === `${query.session_id}.jsonl`)
            .map(({ name, order }) => ({ path: join(sessionDirectory, name), order }))
        : [{ path: sessionPath, order: 0 }];
    const canonicalPaths = async (paths: readonly string[]): Promise<Set<string>> => new Set(await Promise.all(
        paths.map((path) => realpath(path).catch(() => resolve(path))),
    ));
    const included = options.includePaths === undefined ? undefined : await canonicalPaths(options.includePaths);
    const excluded = await canonicalPaths(options.excludePaths ?? []);
    const files = (await Promise.all(
        paths
            .map(async ({ path, order }) => {
                if (included !== undefined || excluded.size > 0) {
                    const canonical = await realpath(path).catch(() => resolve(path));
                    if ((included !== undefined && !included.has(canonical) && options.includeUnindexedPath?.(path) !== true)
                        || excluded.has(canonical)) return undefined;
                }
                const info = await stat(path).catch(() => undefined);
                return info === undefined
                    ? undefined
                    : { path, updatedAt: info.mtime.toISOString(), order };
            }),
    )).flatMap((file) => file === undefined ? [] : [file])
        .sort(compareSearchRank);

    const results: RankedSessionSearchResult[] = [];
    let truncated = false;
    for (const file of files) {
        if (results.length >= maxResults) {
            truncated = true;
            break;
        }
        const result = await searchSessionFile(
            file.path,
            file.updatedAt,
            needle,
            query,
            maxHits,
        );
        if (result !== undefined) results.push({ result, rank: { updatedAt: file.updatedAt, order: file.order } });
    }
    const last = files.at(-1);
    return {
        results,
        truncated,
        ...(last === undefined ? {} : { lastFile: { updatedAt: last.updatedAt, order: last.order } }),
    };
}

export function compareSearchRank(left: SearchFileRank, right: SearchFileRank): number {
    return right.updatedAt.localeCompare(left.updatedAt) || left.order - right.order;
}

export async function searchSessionFile(
    path: string,
    updatedAt: string,
    needle: string,
    query: SessionSearchQuery,
    maxHits: number,
): Promise<SessionSearchResult | undefined> {
    let header: Record<string, unknown> | undefined;
    let title: string | undefined;
    let name: string | null | undefined;
    const hits: SessionSearchHit[] = [];
    const filterToken = /^[\x20-\x7e]+$/.test(needle)
        ? needle.split(" ").reduce(
            (longest, token) => token.length > longest.length ? token : longest,
            "",
        ).toLowerCase()
        : "";

    const stream = Bun.file(path).stream();
    const decoder = new TextDecoder("utf-8");
    let buffered = "";

    const consume = (line: string): void => {
        if (line.length === 0 || line.length > MAX_LINE_BYTES) return;
        if (title !== undefined && filterToken.length > 0
            && canSkipSearchLine(line, filterToken)) return;
        let record: Record<string, unknown>;
        try {
            record = JSON.parse(line) as Record<string, unknown>;
        } catch {
            return;
        }
        if (record.type === "session") {
            header = record;
            return;
        }
        if (record.type === "session_name") {
            if (typeof record.name === "string" || record.name === null) {
                name = record.name as string | null;
            }
            return;
        }
        if (record.type !== "message" && record.type !== "turn_start") return;
        const message = record.message as Record<string, unknown> | undefined;
        if (message === undefined) return;
        const entryId = typeof record.id === "string" ? record.id : null;
        const internal = message.internal === true;
        const role = message.role;
        const content = Array.isArray(message.content) ? message.content : [];

        if (role === "user" && !internal && title === undefined) {
            const text = joinText(content);
            if (text.length > 0) title = text.slice(0, 80);
        }
        if (hits.length >= maxHits) return;

        for (const block of content) {
            if (hits.length >= maxHits) return;
            const hit = blockHit(block, role, internal, entryId, needle, query);
            if (hit !== undefined) hits.push(hit);
        }
    };

    for await (const chunk of stream) {
        buffered += decoder.decode(chunk, { stream: true });
        let newline = buffered.indexOf("\n");
        while (newline !== -1) {
            consume(buffered.slice(0, newline));
            buffered = buffered.slice(newline + 1);
            newline = buffered.indexOf("\n");
        }
        if (buffered.length > MAX_LINE_BYTES) buffered = "";
    }
    consume(buffered);

    if (header === undefined || hits.length === 0) return undefined;
    const workspace = typeof header.cwd === "string" ? header.cwd : "";
    if (query.workspace !== undefined && workspace !== query.workspace) {
        return undefined;
    }
    const sessionId = typeof header.id === "string" ? header.id : "";
    if (sessionId.length === 0) return undefined;
    return {
        session_id: sessionId,
        session_path: path,
        title: name ?? title ?? sessionId,
        workspace,
        updated_at: updatedAt,
        ...(isSessionImportProvenance(header.importedFrom)
            ? { imported_tool: header.importedFrom.tool }
            : {}),
        hits,
    };
}

function canSkipSearchLine(line: string, token: string): boolean {
    // Escapes, non-ASCII text and session metadata require the decoded record.
    // A null message must retain its normal error path.
    if (line[0] !== "{" || line.at(-1) !== "}" || line.includes("\\")
        || !/^[\x20-\x7e]+$/.test(line)
        || line.includes('"session"') || line.includes('"session_name"')
        || /"message" *: *null/.test(line)) return false;
    return !line.toLowerCase().includes(token);
}

function blockHit(
    block: unknown,
    role: unknown,
    internal: boolean,
    entryId: string | null,
    needle: string,
    query: SessionSearchQuery,
): SessionSearchHit | undefined {
    if (typeof block !== "object" || block === null) return undefined;
    const value = block as Record<string, unknown>;

    if (value.type === "text" && typeof value.text === "string") {
        if (internal || (role !== "user" && role !== "assistant")) {
            return undefined;
        }
        if (query.kind !== undefined && query.kind !== "messages") {
            return undefined;
        }
        const snippet = snippetAround(value.text, needle);
        return snippet === undefined ? undefined : {
            kind: role === "user" ? "user_message" : "agent_message",
            snippet,
            entry_id: entryId,
        };
    }

    if (value.type === "tool_call" && typeof value.name === "string") {
        const written = typeof value.input === "object" && value.input !== null
            ? value.input as Record<string, unknown>
            : {};
        const { name, input } = realToolCall({
            type: "tool_call",
            id: String(value.id),
            name: value.name,
            input: written,
        });
        const path = firstText(input, ["file_path", "path"]);
        if (path !== undefined
            && (query.kind === undefined || query.kind === "files")) {
            const snippet = snippetAround(path, needle);
            if (snippet !== undefined) {
                return { kind: "file_edit", snippet, entry_id: entryId };
            }
        }
        if (query.kind !== undefined && query.kind !== "tools") return undefined;
        const command = firstText(input, ["command", "pattern", "query"]);
        const text = command === undefined
            ? name
            : `${name} ${command}`;
        const snippet = snippetAround(text, needle);
        return snippet === undefined ? undefined : {
            kind: "tool_command",
            snippet,
            entry_id: entryId,
        };
    }
    return undefined;
}

function firstText(
    input: Record<string, unknown>,
    keys: readonly string[],
): string | undefined {
    for (const key of keys) {
        const value = input[key];
        if (typeof value === "string" && value.trim().length > 0) return value;
    }
    return undefined;
}

function joinText(content: readonly unknown[]): string {
    return content
        .flatMap((block) => {
            const value = block as Record<string, unknown> | null;
            return value?.type === "text" && typeof value.text === "string"
                ? [value.text]
                : [];
        })
        .join(" ")
        .replace(/\s+/g, " ")
        .trim();
}

export function snippetAround(
    text: string,
    needle: string,
): string | undefined {
    const line = text.replace(/\s+/g, " ").trim();
    const at = line.toLowerCase().indexOf(needle);
    if (at === -1) return undefined;
    if (line.length <= MAX_SNIPPET_LENGTH) return line;
    const start = Math.max(0, at - SNIPPET_LEAD);
    const end = Math.min(line.length, start + MAX_SNIPPET_LENGTH);
    return `${start > 0 ? "…" : ""}${line.slice(start, end)}${
        end < line.length ? "…" : ""
    }`;
}
