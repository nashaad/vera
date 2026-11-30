import { storeListedTitle } from "./agent-registry/session-title.ts";
import type { AgentRegistry, RegisteredAgentSummary } from "./agent-registry.ts";

export const MAX_SESSION_TITLES = 200;
export type SessionTitleLookup = (ids: readonly string[]) => Promise<readonly (string | null)[]>;

export function titlesFromSortedSummaries(ids: readonly string[], summaries: readonly RegisteredAgentSummary[]): (string | null)[] {
    if (ids.length > MAX_SESSION_TITLES) throw new Error("Too many session titles requested");
    return ids.map((id) => {
        let low = 0;
        let high = summaries.length;
        while (low < high) {
            const mid = Math.floor((low + high) / 2);
            const comparison = summaries[mid]!.id.localeCompare(id);
            if (comparison < 0) low = mid + 1;
            else high = mid;
        }
        while (low < summaries.length && summaries[low]!.id.localeCompare(id) === 0) {
            const summary = summaries[low]!;
            if (summary.id === id) return summary.title ?? null;
            low += 1;
        }
        return null;
    });
}

export async function titlesFromSessionIndex(
    ids: readonly string[], registry: AgentRegistry, stored: ReadonlyMap<string, RegisteredAgentSummary>, ready: Promise<unknown>,
): Promise<(string | null)[]> {
    if (ids.length > MAX_SESSION_TITLES) throw new Error("Too many session titles requested");
    await ready;
    return ids.map((id) => {
        const resident = registry.agents.get(id);
        return resident === undefined ? stored.get(id)?.title ?? null : storeListedTitle(resident.store) ?? null;
    });
}
