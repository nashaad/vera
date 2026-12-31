import { isAbsolute } from "node:path";

import type {
    SessionSearchHit,
    SessionSearchKind,
    SessionSearchMatch,
    SessionSearchRequest,
    SessionSearchResult,
} from "../../../ui/src/protocol/bridge.ts";

// The main process imports only this file from this folder. The task is `vera session-search`, whose code is src/session-search/.

const MAX_QUERY_CHARS = 200;
const MAX_ID_CHARS = 128;
// A search returns at most 20 sessions and 50 hits for one session; more is a reply the desktop refuses.
const MAX_MATCHES = 20;
const MAX_HITS = 50;
const HIT_KINDS: readonly SessionSearchKind[] = ["user_message", "agent_message", "tool_command", "file_edit"];

// The query as the search process takes it.
export interface SessionSearchTask {
    readonly query: string;
    readonly workspace?: string;
    readonly session_id?: string;
    readonly session_path?: string;
}

type Fields = Record<string, unknown>;

export function searchArgument(value: unknown): SessionSearchRequest | undefined {
    if (!isFields(value)) return undefined;
    const query = typeof value.query === "string" ? value.query.trim() : "";
    if (query.length === 0 || query.length > MAX_QUERY_CHARS) return undefined;
    const workspace = typeof value.workspace === "string" && isAbsolute(value.workspace) ? value.workspace : undefined;
    const agentId = typeof value.agentId === "string" && value.agentId.length > 0 && value.agentId.length <= MAX_ID_CHARS
        ? value.agentId
        : undefined;
    const sessionPath = agentId !== undefined && typeof value.sessionPath === "string" && isAbsolute(value.sessionPath)
        ? value.sessionPath
        : undefined;
    return {
        query,
        ...(workspace === undefined ? {} : { workspace }),
        ...(agentId === undefined ? {} : { agentId }),
        ...(sessionPath === undefined ? {} : { sessionPath }),
        ...(value.surface === "page" ? { surface: "page" as const } : {}),
    };
}

export function sessionSearchTask(request: SessionSearchRequest): SessionSearchTask {
    return {
        query: request.query,
        ...(request.workspace === undefined ? {} : { workspace: request.workspace }),
        ...(request.agentId === undefined ? {} : { session_id: request.agentId }),
        ...(request.sessionPath === undefined ? {} : { session_path: request.sessionPath }),
    };
}

// The process answers with the stored field names; the window gets its own.
export function parseSessionSearchTaskReply(value: unknown): SessionSearchResult | undefined {
    if (!isFields(value) || typeof value.truncated !== "boolean" || !Array.isArray(value.results)) return undefined;
    if (value.results.length > MAX_MATCHES) return undefined;
    const matches: SessionSearchMatch[] = [];
    for (const entry of value.results) {
        const match = parseMatch(entry);
        if (match === undefined) return undefined;
        matches.push(match);
    }
    return { ok: true, matches, truncated: value.truncated };
}

function parseMatch(value: unknown): SessionSearchMatch | undefined {
    if (!isFields(value)) return undefined;
    const { session_id: agentId, title, workspace, updated_at, hits } = value;
    if (typeof agentId !== "string" || agentId.length === 0 || typeof title !== "string" || typeof workspace !== "string") return undefined;
    const updatedAt = typeof updated_at === "string" ? Date.parse(updated_at) : Number.NaN;
    if (!Number.isFinite(updatedAt) || !Array.isArray(hits) || hits.length > MAX_HITS) return undefined;
    const parsedHits: SessionSearchHit[] = [];
    for (const hit of hits) {
        if (!isFields(hit) || typeof hit.snippet !== "string") return undefined;
        const { snippet, entry_id: entryId } = hit;
        if (entryId !== null && typeof entryId !== "string") return undefined;
        const kind = HIT_KINDS.find((candidate) => candidate === hit.kind);
        if (kind === undefined) return undefined;
        parsedHits.push({ kind, snippet, entryId });
    }
    return { agentId, title, workspace, updatedAt, hits: parsedHits };
}

function isFields(value: unknown): value is Fields {
    return typeof value === "object" && value !== null && !Array.isArray(value);
}
