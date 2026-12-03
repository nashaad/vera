import type { FilterKind, FilterSet } from "./discovery-types.ts";

export const TAG_LIMIT = 32;
export const TAG_LIMIT_MESSAGE = `Choose up to ${TAG_LIMIT} tags`;
export const BOUND_MESSAGE = "The lower bound exceeds the upper bound";

// Returns the new set, or the notice that explains why the value was refused.
export function addFilter(filters: FilterSet, kind: FilterKind, value: string): FilterSet | string | undefined {
    const next: { -readonly [K in keyof FilterSet]: FilterSet[K] } = { ...filters };
    if (kind === "include" || kind === "exclude") {
        const added = value.split(",").map(tag => tag.trim().replace(/^#/, "")).filter(Boolean);
        if (!added.length) return undefined;
        const tags = [...new Set([...(filters[kind] ?? []), ...added])];
        if (tags.length > TAG_LIMIT) return TAG_LIMIT_MESSAGE;
        next[kind] = tags;
    } else {
        if (!value) return undefined;
        next[kind] = value;
    }
    const dates = next.after !== undefined && next.through !== undefined && next.after > next.through;
    const sizes = next.min !== undefined && next.max !== undefined && Number(next.min) > Number(next.max);
    return dates || sizes ? BOUND_MESSAGE : next;
}

export function removeFilter(filters: FilterSet, kind: FilterKind, value: string): FilterSet {
    const next: { -readonly [K in keyof FilterSet]: FilterSet[K] } = { ...filters };
    const current = filters[kind];
    if (Array.isArray(current) && current.length > 1) next[kind as "include" | "exclude"] = current.filter(tag => tag !== value);
    else delete next[kind];
    return next;
}
