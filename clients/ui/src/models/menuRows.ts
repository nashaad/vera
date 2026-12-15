import { brandName } from "../../../../src/model/model-names.ts";
import { allModels, matchesQuery, NUMBERED_ROWS, sameModel, shortModelName, type ModelRef } from "./catalog.ts";
import { recommendedModels } from "./recommendations.ts";
import type { EffortLevel, ModelChoice, ModelEntry, ModelSettings } from "./settings.ts";

export const RECENT_LIMIT = 4;
export const PROVIDER_ROW_LIMIT = 5;

export type ModelMenuTab = "all" | "favorites";

export interface MenuModelRow {
    readonly entry: ModelEntry;
    readonly current: boolean;
}

export interface MenuModelGroup {
    readonly provider: string;
    readonly total: number;
    /** Every model the provider lists, which is the number Settings shows behind its provider filter. */
    readonly listed: number;
    readonly rows: readonly MenuModelRow[];
}

export interface ModelMenuRows {
    readonly searching: boolean;
    readonly search: readonly MenuModelRow[];
    readonly recommended: readonly MenuModelRow[];
    readonly shortlist: readonly MenuModelRow[];
    readonly recent: readonly MenuModelRow[];
    readonly groups: readonly MenuModelGroup[];
    readonly catalogTotal: number;
}

export interface ModelMenuOptions {
    readonly recent?: readonly ModelRef[];
    readonly connectedProviders?: ReadonlySet<string>;
}

export function buildMenuRows(
    settings: ModelSettings,
    choice: ModelChoice | undefined,
    query: string,
    options: ModelMenuOptions = {},
): ModelMenuRows {
    const searching = query.trim().length > 0;
    const connected = (provider: string): boolean => options.connectedProviders === undefined || options.connectedProviders.has(provider);
    const row = (entry: ModelEntry): MenuModelRow => ({ entry, current: choice !== undefined && sameModel(entry, choice) });
    const shown = (entry: ModelEntry): boolean => entry.available && !entry.hidden && connected(entry.provider);
    const search = searching
        ? allModels(settings).filter((entry) => entry.available && matchesQuery(entry, query))
            .filter((entry, index, list) => list.findIndex((candidate) => sameModel(candidate, entry)) === index)
            .map(row)
        : [];
    const shortlist = searching ? [] : settings.shortlist
        .filter((entry) => entry.available || (choice !== undefined && sameModel(entry, choice)))
        .map(row);
    const recent: MenuModelRow[] = [];
    if (!searching) {
        // History first, then the current model and favorites, so keys 1 to 4
        // address whichever rows exist. The running model stays even when its
        // provider dropped it, so its number can say why instead of doing nothing.
        const offer = (entry: ModelEntry | undefined, running = false): void => {
            if (entry === undefined || recent.length >= RECENT_LIMIT) return;
            if ((!running && !shown(entry)) || recent.some((candidate) => sameModel(candidate.entry, entry))) return;
            recent.push(row(entry));
        };
        for (const ref of options.recent ?? []) offer(settings.catalog.find((candidate) => sameModel(candidate, ref)));
        if (choice !== undefined) offer(allModels(settings).find((candidate) => sameModel(candidate, choice)), true);
        for (const favorite of settings.shortlist) offer(favorite);
    }
    // A recommended pick already in Recent is left out, so the two blocks never show a model twice.
    const recommended = searching ? [] : recommendedModels(settings.catalog, options.connectedProviders)
        .filter((entry) => !recent.some((candidate) => sameModel(candidate.entry, entry)))
        .map(row);
    const catalog = searching ? [] : allModels(settings).filter(shown);
    const listed = new Map<string, number>();
    for (const entry of allModels(settings)) listed.set(entry.provider, (listed.get(entry.provider) ?? 0) + 1);
    const groups = new Map<string, MenuModelRow[]>();
    for (const entry of catalog) {
        const rows = groups.get(entry.provider) ?? [];
        rows.push(row(entry));
        groups.set(entry.provider, rows);
    }
    return {
        searching, search, recommended, shortlist, recent,
        groups: [...groups].map(([provider, rows]) => ({ provider, total: rows.length, listed: listed.get(provider) ?? rows.length, rows })),
        catalogTotal: searching ? search.length : catalog.length,
    };
}

// True when favorites exist and none of them can run, so a bare "no favorites" would lie.
export function allFavoritesUnavailable(settings: ModelSettings): boolean {
    return settings.shortlist.length > 0 && settings.shortlist.every((entry) => !entry.available);
}

export function pickOrder(
    rows: ModelMenuRows,
    tab: ModelMenuTab = "all",
    openGroups?: ReadonlySet<string>,
    recommendedOpen = true,
): readonly MenuModelRow[] {
    if (rows.searching) return rows.search.filter((row) => row.entry.available);
    if (tab === "favorites") return rows.shortlist.filter((row) => row.entry.available);
    const groups = rows.groups
        .filter((group) => openGroups === undefined || openGroups.has(group.provider))
        .flatMap((group) => group.rows.slice(0, PROVIDER_ROW_LIMIT));
    // Recent is filled from the same models the later sections list, so each model is walked once.
    return [...rows.recent, ...(recommendedOpen ? rows.recommended : []), ...groups]
        .filter((row, index, list) => row.entry.available
            && list.findIndex((candidate) => sameModel(candidate.entry, row.entry)) === index);
}

// Keys 1 to NUMBERED_ROWS address the recent rows only while the search is empty.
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
    const declared = settings.providers?.find((entry) => entry.id === provider)?.label;
    // A custom endpoint's label is its id, so the brand map still decides its casing.
    if (declared !== undefined && declared !== provider) return declared;
    return brandName(provider) ?? declared ?? provider;
}

// The provider's name when another provider offers a model shown under the same name.
export function sharedNameProvider(settings: ModelSettings, ref: ModelRef): string | undefined {
    const provider = ref.provider ?? settings.provider;
    if (provider === undefined) return undefined;
    const name = shortModelName(settings, ref).toLowerCase();
    const shared = allModels(settings).some((entry) =>
        entry.provider !== provider
        && entry.available
        && (entry.shortLabel ?? entry.label).toLowerCase() === name);
    return shared ? providerLabel(settings, provider) : undefined;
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
