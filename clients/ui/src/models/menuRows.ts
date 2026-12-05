import { allModels, matchesQuery, NUMBERED_ROWS, sameModel, type ModelRef } from "./catalog.ts";
import { recommendedModels } from "./recommendations.ts";
import type { EffortLevel, ModelChoice, ModelEntry, ModelSettings } from "./settings.ts";

export const MENU_PAGE_SIZE = 20;
const RECENT_LIMIT = 3;

export interface MenuModelRow {
    readonly entry: ModelEntry;
    readonly current: boolean;
}

export interface MenuModelGroup {
    readonly provider: string;
    readonly rows: readonly MenuModelRow[];
}

export interface ModelMenuRows {
    readonly searching: boolean;
    readonly recommended: readonly MenuModelRow[];
    readonly shortlist: readonly MenuModelRow[];
    readonly recent: readonly MenuModelRow[];
    readonly groups: readonly MenuModelGroup[];
    readonly catalogTotal: number;
    readonly page: number;
    readonly pages: number;
}

export interface ModelMenuOptions {
    readonly recent?: readonly ModelRef[];
    readonly connectedProviders?: ReadonlySet<string>;
    readonly page?: number;
}

export function buildMenuRows(
    settings: ModelSettings,
    choice: ModelChoice | undefined,
    query: string,
    options: ModelMenuOptions = {},
): ModelMenuRows {
    const searching = query.trim().length > 0;
    const row = (entry: ModelEntry): MenuModelRow => ({ entry, current: choice !== undefined && sameModel(entry, choice) });
    const recommended = searching ? [] : recommendedModels(settings.catalog, options.connectedProviders).map(row);
    const shortlist = searching ? [] : settings.shortlist
        .filter((entry) => entry.available || (choice !== undefined && sameModel(entry, choice)))
        .map(row);
    const excluded = [...recommended, ...shortlist].map((item) => item.entry);
    const recent: MenuModelRow[] = [];
    if (!searching) {
        for (const ref of options.recent ?? []) {
            const entry = settings.catalog.find((candidate) => sameModel(candidate, ref));
            if (entry === undefined || !entry.available
                || (options.connectedProviders !== undefined && !options.connectedProviders.has(entry.provider))
                || excluded.some((candidate) => sameModel(candidate, entry))
                || recent.some((candidate) => sameModel(candidate.entry, entry))) continue;
            recent.push(row(entry));
            if (recent.length === RECENT_LIMIT) break;
        }
    }
    const catalog = allModels(settings).filter((entry) => matchesQuery(entry, query)
        && (entry.available || (choice !== undefined && sameModel(entry, choice))));
    const pages = Math.max(1, Math.ceil(catalog.length / MENU_PAGE_SIZE));
    const page = Math.max(0, Math.min(options.page ?? 0, pages - 1));
    const groups = new Map<string, MenuModelRow[]>();
    for (const entry of catalog.slice(page * MENU_PAGE_SIZE, (page + 1) * MENU_PAGE_SIZE)) {
        const rows = groups.get(entry.provider) ?? [];
        rows.push(row(entry));
        groups.set(entry.provider, rows);
    }
    return {
        searching, recommended, shortlist, recent,
        groups: [...groups].map(([provider, rows]) => ({ provider, rows })),
        catalogTotal: catalog.length, page, pages,
    };
}

// True when favorites exist and none of them can run, so a bare "no favorites" would lie.
export function allFavoritesUnavailable(settings: ModelSettings): boolean {
    return settings.shortlist.length > 0 && settings.shortlist.every((entry) => !entry.available);
}

export function pickOrder(rows: ModelMenuRows): readonly MenuModelRow[] {
    return [...rows.recommended, ...rows.shortlist, ...rows.recent, ...rows.groups.flatMap((group) => group.rows)]
        .filter((row) => row.entry.available);
}

// Keys 1 to NUMBERED_ROWS address the shortlist only while the search is empty.
export function numberKeySlot(key: string, searching: boolean): number | undefined {
    if (searching) return undefined;
    const value = Number(key);
    if (!Number.isInteger(value) || value < 1 || value > NUMBERED_ROWS) return undefined;
    return value - 1;
}

export function moveFocus(count: number, current: number | undefined, step: 1 | -1): number | undefined {
    if (count === 0) return undefined;
    if (current === undefined) return step === 1 ? 0 : count - 1;
    return Math.min(count - 1, Math.max(0, current + step));
}

export function providerLabel(settings: ModelSettings, provider: string): string {
    return settings.providers?.find((entry) => entry.id === provider)?.label ?? provider;
}

// A shortlist row shows the model's default effort; rows from outside the shortlist show the provider.
export function shortlistSub(settings: ModelSettings, entry: ModelEntry): string {
    if (entry.defaultLevel === undefined) return providerLabel(settings, entry.provider);
    return levelLabel(entry.levels, entry.defaultLevel);
}

export function rowTitle(settings: ModelSettings, entry: ModelEntry): string {
    return `${entry.label} · ${providerLabel(settings, entry.provider)}`;
}

// Names an effort from the levels of the model it belongs to. The catalog helper reads the
// current model's levels, which are wrong for a New Chat pick of another model.
export function levelLabel(levels: readonly EffortLevel[], id: string): string {
    return levels.find((level) => level.id === id)?.label ?? capitalize(id);
}

export function effortText(entry: ModelEntry, effort: string | undefined): string {
    return effort === undefined ? "Default" : levelLabel(entry.levels, effort);
}

const EFFORT_ORDER = ["off", "minimal", "low", "medium", "high", "xhigh", "max"];

// The host lists levels highest first; the slider runs from least to most effort.
export function sliderLevels(levels: readonly EffortLevel[]): readonly EffortLevel[] {
    const rank = (id: string): number => EFFORT_ORDER.indexOf(id);
    if (levels.every((level) => rank(level.id) >= 0)) return [...levels].sort((a, b) => rank(a.id) - rank(b.id));
    return [...levels].reverse();
}

// The slider position: the chosen level, else the model's default level, else the first level.
export function effortIndex(entry: ModelEntry, effort: string | undefined): number {
    const levels = sliderLevels(entry.levels);
    const chosen = effort === undefined ? -1 : levels.findIndex((level) => level.id === effort);
    if (chosen >= 0) return chosen;
    return Math.max(0, levels.findIndex((level) => level.id === entry.defaultLevel));
}

function capitalize(text: string): string {
    return text.length === 0 ? text : text.charAt(0).toUpperCase() + text.slice(1).replaceAll("_", " ");
}
