import type { AgentListFacts, ListAgentsOptions } from "../protocol/client.ts";
import type { ModelRef } from "./catalog.ts";

export const RECENT_SESSION_PAGE_SIZE = 10;

type ListAgents = (options?: ListAgentsOptions) => Promise<AgentListFacts>;
export type RecentModelLoader = (listener: (models: readonly ModelRef[]) => void) => () => void;

export function createRecentModelLoader(listAgents: ListAgents): RecentModelLoader {
    let pending = false;
    let listener: ((models: readonly ModelRef[]) => void) | undefined;
    const complete = (models: readonly ModelRef[]): void => {
        pending = false;
        const notify = listener;
        listener = undefined;
        notify?.(models);
    };
    return (next) => {
        listener = next;
        if (!pending) {
            pending = true;
            void loadRecentModels(listAgents).then(complete, () => complete([]));
        }
        return () => {
            if (listener === next) listener = undefined;
        };
    };
}

export async function loadRecentModels(
    listAgents: (options?: ListAgentsOptions) => Promise<AgentListFacts>,
): Promise<readonly ModelRef[]> {
    const page = await listAgents({ limit: RECENT_SESSION_PAGE_SIZE, order: "recent", include: ["model"] });
    const models: ModelRef[] = [];
    const seen = new Set<string>();
    for (const value of page.agents.slice(0, RECENT_SESSION_PAGE_SIZE)) {
        if (!isRecord(value) || !isRecord(value.facts) || !isRecord(value.facts.model)) continue;
        const { provider, model } = value.facts.model;
        if (typeof provider !== "string" || provider.length === 0 || typeof model !== "string" || model.length === 0) continue;
        const key = `${provider}/${model}`;
        if (seen.has(key)) continue;
        seen.add(key);
        models.push({ provider, model });
    }
    return models;
}

function isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === "object" && value !== null && !Array.isArray(value);
}
