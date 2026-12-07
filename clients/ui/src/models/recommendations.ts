import type { ModelEntry } from "./settings.ts";

const ROLE_ORDER = ["Best for hard problems", "Everyday", "Quick tasks"];
const RECOMMENDATION_LIMIT = 3;

export function recommendedModels(
    catalog: readonly ModelEntry[],
    connectedProviders?: ReadonlySet<string>,
): readonly ModelEntry[] {
    const candidates = catalog.filter((entry) => entry.recommended && entry.available
        && (connectedProviders === undefined || connectedProviders.has(entry.provider)));
    candidates.sort((left, right) => roleRank(left) - roleRank(right)
        || (left.recommendedOrder ?? Number.MAX_SAFE_INTEGER) - (right.recommendedOrder ?? Number.MAX_SAFE_INTEGER));
    const seen = new Set<string>();
    const result: ModelEntry[] = [];
    for (const entry of candidates) {
        const key = entry.recommendedOrder === undefined ? entry.model : String(entry.recommendedOrder);
        if (seen.has(key)) continue;
        seen.add(key);
        result.push(entry);
        if (result.length === RECOMMENDATION_LIMIT) break;
    }
    return result;
}

function roleRank(entry: ModelEntry): number {
    if (entry.role === undefined) return ROLE_ORDER.length + 1;
    const rank = ROLE_ORDER.indexOf(entry.role);
    return rank === -1 ? ROLE_ORDER.length : rank;
}

// Onboarding starts on the everyday pick when there is one, otherwise on the first card.
export function preferredStarter(models: readonly ModelEntry[]): ModelEntry | undefined {
    return models.find((entry) => entry.role === "Everyday") ?? models[0];
}

// A saved model stays selected while the catalog lists it; with no cards and no saved model the step starts empty.
export function starterSelection(
    catalog: readonly ModelEntry[],
    provider: string,
    savedModel: string,
): string {
    if (savedModel !== "" && catalog.some((entry) => entry.model === savedModel)) return savedModel;
    return preferredStarter(recommendedModels(catalog, new Set([provider])))?.model ?? "";
}
