import { pageServerBase, readPageServerUrlThroughHost } from "../../../src/page-server/host-client.ts";
import { isUsageSessionId } from "../../../src/page-server/usage-ids.ts";
import type { UsageLifetime, UsageLifetimeResult } from "../../ui/src/protocol/bridge.ts";

const TIMEOUT_MS = 5_000;
const NO_CALLS: UsageLifetime = { inputTokens: 0, outputTokens: 0, calls: 0, compactions: 0 };

// The counters only; the page server does the reading.
export async function readUsageLifetime(
    socketPath: string,
    agentId: string,
    includeSubagents: boolean,
): Promise<UsageLifetimeResult> {
    if (!isUsageSessionId(agentId)) {
        return { ok: false, reason: "That session cannot be read." };
    }
    try {
        const pageServer = await readPageServerUrlThroughHost(socketPath, TIMEOUT_MS);
        if ("unavailable" in pageServer) return { ok: false, reason: pageServer.unavailable };
        const base = pageServerBase(pageServer.url);
        if (base === undefined) {
            return { ok: false, reason: "The host gave a page address this window does not open." };
        }
        const url = new URL("api/usage/lifetime", base);
        url.searchParams.set("session", agentId);
        if (includeSubagents) url.searchParams.set("subagents", "1");
        const response = await fetch(url, { signal: AbortSignal.timeout(TIMEOUT_MS) });
        if (!response.ok) {
            return response.status === 404
                ? { ok: true, lifetime: NO_CALLS }
                : { ok: false, reason: "The session totals could not be read." };
        }
        const lifetime = parseLifetime(await response.json());
        return lifetime === undefined
            ? { ok: false, reason: "The session totals came back in a form this window could not read." }
            : { ok: true, lifetime };
    } catch {
        return { ok: false, reason: "The session totals could not be read." };
    }
}

export function parseLifetime(value: unknown): UsageLifetime | undefined {
    if (typeof value !== "object" || value === null || Array.isArray(value)) return undefined;
    const record = value as Record<string, unknown>;
    const inputTokens = count(record.inputTokens);
    const outputTokens = count(record.outputTokens);
    const calls = count(record.calls);
    const compactions = count(record.compactions);
    if (inputTokens === undefined || outputTokens === undefined || calls === undefined || compactions === undefined) {
        return undefined;
    }
    return { inputTokens, outputTokens, calls, compactions };
}

function count(value: unknown): number | undefined {
    return typeof value === "number" && Number.isSafeInteger(value) && value >= 0
        ? value
        : undefined;
}
