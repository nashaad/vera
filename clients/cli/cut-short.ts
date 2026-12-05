import { listAgentPageThroughHost } from "../../src/host/agent-list-client.ts";
import { listRestartRecordsThroughHost } from "../../src/host/restart-records-client.ts";

export async function cutShortOutput(socketPath: string, json: boolean): Promise<string> {
    const records = await listRestartRecordsThroughHost(socketPath);
    const newest = [...records].sort((a, b) => Date.parse(b.at) - Date.parse(a.at));
    const seen = new Set<string>();
    const rows = newest.filter(({ session_id }) => {
        if (seen.has(session_id)) return false;
        seen.add(session_id);
        return true;
    });
    if (json) return JSON.stringify(rows);
    if (rows.length === 0) return "No cut-short sessions.";
    const names = new Map<string, string>();
    let cursor: string | undefined;
    do {
        const page = await listAgentPageThroughHost(socketPath, { limit: 100, ...(cursor ? { cursor } : {}) }).catch(() => undefined);
        if (!page) break;
        for (const agent of page.agents) {
            if (!seen.delete(agent.id)) continue;
            const label = agent.name || agent.title;
            if (label) names.set(agent.id, label);
        }
        cursor = page.nextCursor;
    } while (seen.size && cursor);
    return rows.map(({ session_id, cause, at }) =>
        [session_id, names.get(session_id), cause, at].filter(Boolean).join("\t")
    ).join("\n");
}
