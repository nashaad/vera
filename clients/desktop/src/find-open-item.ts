import { listAgentPageThroughHost } from "../../../src/host/agent-list-client.ts";
import type { OpenTarget } from "../../../src/open-target.ts";
import { callArc } from "./arc-requests.ts";
import { noteTitle } from "./palette-requests.ts";

export type OpenItemLookup =
    | { readonly found: true; readonly title: string; readonly workspace?: string; readonly chat?: true }
    | { readonly found: false; readonly message: string };

const LOOKUP_LIMIT = 10;
const LOOKUP_TIMEOUT_MS = 8_000;
const LOOKUP_FAILED = "Vera could not look that up.";

export async function findOpenItem(socketPath: string, target: OpenTarget): Promise<OpenItemLookup> {
    try {
        return await lookup(socketPath, target);
    } catch {
        return { found: false, message: LOOKUP_FAILED };
    }
}

function lookup(socketPath: string, target: OpenTarget): Promise<OpenItemLookup> {
    if (target.kind === "task") return findTask(socketPath, target.id);
    if (target.kind === "note") return findNote(socketPath, target.id);
    return findChat(socketPath, target.id);
}

async function findTask(socketPath: string, id: string): Promise<OpenItemLookup> {
    const reply = await callArc(socketPath, "get_task", { ref: id });
    if (!reply.ok) {
        return reply.code === "not_found" ? missing(`There is no task ${id}.`) : { found: false, message: reply.message };
    }
    if (reply.result === null) return missing(`There is no task ${id}.`);
    return { found: true, title: reply.result.title };
}

async function findNote(socketPath: string, id: string): Promise<OpenItemLookup> {
    const reply = await noteTitle(socketPath, id);
    return reply.ok ? { found: true, title: reply.title || "Note" } : { found: false, message: reply.reason };
}

async function findChat(socketPath: string, id: string): Promise<OpenItemLookup> {
    const page = await listAgentPageThroughHost(socketPath, { query: id, limit: LOOKUP_LIMIT }, LOOKUP_TIMEOUT_MS);
    const row = page.agents.find((agent) => agent.id === id);
    if (row === undefined) {
        const unreachable = (page.unavailableWorkers?.length ?? 0) > 0;
        return missing(unreachable ? "That chat cannot be reached right now." : "There is no chat with that id.");
    }
    return {
        found: true,
        title: row.name || row.title || "Chat",
        workspace: row.workspace,
        ...(row.chat === true ? { chat: true as const } : {}),
    };
}

function missing(message: string): OpenItemLookup {
    return { found: false, message };
}
