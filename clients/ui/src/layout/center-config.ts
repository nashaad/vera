import { MAX_TABS } from "./model.ts";

export const DEFAULT_CENTER_TABS_MAX = 4;
export const DEFAULT_CENTER_TABS_PROJECT_MAX = 1;

export interface CenterTabsConfig {
    readonly max: number;
    readonly projectMax: number;
}

function validLimit(value: unknown, fallback: number): number {
    return typeof value === "number" && Number.isInteger(value) && value >= 1 && value <= MAX_TABS ? value : fallback;
}

// `desktop.centerTabs` from Home config. A value that is not a whole number from 1 to MAX_TABS takes its default.
export function parseCenterTabsConfig(value: unknown): CenterTabsConfig {
    const raw = typeof value === "object" && value !== null && !Array.isArray(value) ? value as Record<string, unknown> : {};
    return {
        max: validLimit(raw.max, DEFAULT_CENTER_TABS_MAX),
        projectMax: validLimit(raw.projectMax, DEFAULT_CENTER_TABS_PROJECT_MAX),
    };
}
