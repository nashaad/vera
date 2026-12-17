import { existsSync } from "node:fs";

import type { ListedAgentsPage } from "../../src/host/agent-list-client.ts";
import { readLastAssistantReply } from "../../src/session-export.ts";
import { defaultSessionPath } from "../../src/store/session-store.ts";
import { resolveAgentIdentifier } from "./agent-id.ts";

const SESSION_UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export class LastReplyExportError extends Error {}

interface ResolvedSessionPath {
    readonly path: string;
    readonly unusedLiveSession: boolean;
}

export async function exportLastReply(
    selector: string,
    listSessions: () => Promise<ListedAgentsPage>,
): Promise<string> {
    const session = await resolveSessionPath(selector, listSessions);
    try {
        const text = await readLastAssistantReply(session.path);
        if (text === undefined) {
            throw new LastReplyExportError(`No saved assistant reply in session: ${selector}`);
        }
        return text;
    } catch (error) {
        if (error instanceof Error && "code" in error && error.code === "ENOENT") {
            throw new LastReplyExportError(session.unusedLiveSession
                ? `No saved assistant reply in session: ${selector}`
                : `Session not found: ${selector}`);
        }
        throw error;
    }
}

async function resolveSessionPath(
    selector: string,
    listSessions: () => Promise<ListedAgentsPage>,
): Promise<ResolvedSessionPath> {
    if (existsSync(selector)) return { path: selector, unusedLiveSession: false };
    const listing = await listSessions();
    const unavailable = listing.unavailableWorkers ?? [];
    const isUuid = SESSION_UUID.test(selector);
    if (!isUuid && unavailable.length > 0) {
        throw new LastReplyExportError(
            `Cannot resolve session name ${selector}: session listing is incomplete. Use a UUID or path.`,
        );
    }
    const resolved = resolveAgentIdentifier(selector, listing.agents);
    if (resolved.status === "ambiguous") {
        throw new LastReplyExportError(
            `Ambiguous session name ${selector}: ${resolved.candidates.join(", ")}`,
        );
    }
    const session = listing.agents.find((agent) => agent.id === resolved.id);
    if (session !== undefined) {
        return {
            path: session.session_path,
            unusedLiveSession: session.live && session.has_user_content === false,
        };
    }
    if (isUuid) {
        const path = defaultSessionPath(selector);
        if (unavailable.length === 0 || existsSync(path)) {
            return { path, unusedLiveSession: false };
        }
        throw new LastReplyExportError(
            `Cannot resolve session ${selector}: session listing is incomplete. Use a path.`,
        );
    }
    const looksLikePath = selector.includes("/") || selector.startsWith(".") || selector.endsWith(".jsonl");
    throw new LastReplyExportError(looksLikePath
        ? `Session not found: ${selector}`
        : `Session not found: ${selector}. Handles and titles need a running host; use a UUID or path.`);
}
