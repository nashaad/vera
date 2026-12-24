import type { PluginListing } from "./catalog.ts";
import { pluginName, type PluginItem } from "./items.ts";
import { itemName } from "./itemNames.ts";

export type PluginsTab = "plugins" | "skills";
export type SectionId = "yours" | "add" | "folder" | "included";

export interface ItemRow {
    readonly type: "item";
    readonly key: string;
    readonly name: string;
    readonly description: string;
    readonly item: PluginItem;
}

export interface ListingRow {
    readonly type: "listing";
    readonly key: string;
    readonly name: string;
    readonly description: string;
    readonly listing: PluginListing;
}

export type SectionRow = ItemRow | ListingRow;

export interface PluginPageSection {
    readonly id: SectionId;
    readonly heading: string | undefined;
    // Under a heading, at most six rows until the section is opened; every match while searching.
    readonly rows: readonly SectionRow[];
    readonly canExpand: boolean;
    // How many match, counting the ones past the limit.
    readonly total: number;
    readonly emptyLine: string | undefined;
}

interface SectionSpec {
    readonly id: SectionId;
    readonly heading: string | undefined;
    readonly rows: readonly SectionRow[];
    // Kept when it has no rows, so the page can say why it is empty.
    readonly keepEmpty?: boolean;
    readonly emptyLine?: string;
}

const ROW_LIMIT = 6;
const NO_OPENED: ReadonlySet<SectionId> = new Set();
const NO_FOLDER_SKILLS_LINE = "No skills in this folder yet.";
const MISSING_FOLDER_LINE = "This folder no longer exists. Choose another one to see its skills.";

export function pluginsTabSections(
    items: readonly PluginItem[],
    listings: readonly PluginListing[],
    query: string,
    opened: ReadonlySet<SectionId> = NO_OPENED,
): PluginPageSection[] {
    const installed = new Set(items.filter(isPluginPackage).map((item) => item.name));
    const offers = listings.filter((listing) => !installed.has(listing.id));
    const yoursHeading = offers.length > 0 ? "Yours" : undefined;
    return presentSections([
        { id: "yours", heading: yoursHeading, rows: items.filter(isYoursPlugin).map(itemRow) },
        { id: "add", heading: "Add to Vera", rows: offers.map(listingRow) },
    ], query, opened);
}

export function skillsTabSections(
    items: readonly PluginItem[],
    folder: string | undefined,
    folderMissing: boolean,
    query: string,
    opened: ReadonlySet<SectionId> = NO_OPENED,
): PluginPageSection[] {
    const skills = items.filter((item) => item.kind === "skills");
    const folderRows = folderMissing ? [] : rowsInScope(skills, "folder");
    return presentSections([
        { id: "yours", heading: "Yours", rows: rowsInScope(skills, "home") },
        {
            id: "folder",
            heading: "In folder",
            rows: folderRows,
            keepEmpty: folder !== undefined,
            emptyLine: folderMissing ? MISSING_FOLDER_LINE : NO_FOLDER_SKILLS_LINE,
        },
        { id: "included", heading: "Included with Vera", rows: rowsInScope(skills, "builtin") },
    ], query, opened);
}

export function noMatchLine(query: string, sections: readonly PluginPageSection[]): string | undefined {
    const shown = query.trim();
    if (shown.length === 0 || sections.length > 0) return undefined;
    return `Nothing matches “${shown}”.`;
}

function isPluginPackage(item: PluginItem): boolean {
    return item.kind === "plugins";
}

// Installed extensions count; the ones included with Vera do not.
function isYoursPlugin(item: PluginItem): boolean {
    return isPluginPackage(item) || (item.kind === "extensions" && item.scope !== "builtin");
}

function rowsInScope(skills: readonly PluginItem[], scope: PluginItem["scope"]): SectionRow[] {
    return skills.filter((item) => item.scope === scope).map(itemRow);
}

function itemRow(item: PluginItem): ItemRow {
    return { type: "item", key: item.key, name: pluginName(item), description: rowDescription(item), item };
}

export function rowDescription(item: PluginItem): string {
    return isPluginPackage(item) ? item.source?.about ?? "" : item.description;
}

function listingRow(listing: PluginListing): ListingRow {
    return { type: "listing", key: `listing:${listing.id}`, name: itemName(listing.name), description: listing.tagline, listing };
}

function presentSections(
    specs: readonly SectionSpec[],
    query: string,
    opened: ReadonlySet<SectionId>,
): PluginPageSection[] {
    const needle = query.trim().toLowerCase();
    return specs
        .map((spec) => presentSection(spec, needle, opened))
        .filter((section): section is PluginPageSection => section !== undefined);
}

function presentSection(
    spec: SectionSpec,
    needle: string,
    opened: ReadonlySet<SectionId>,
): PluginPageSection | undefined {
    const matching = sortRows(spec.rows).filter((row) => rowMatches(row, needle));
    const searching = needle.length > 0;
    const keepEmpty = spec.keepEmpty === true && !searching;
    if (matching.length === 0 && !keepEmpty) return undefined;
    // A section with no heading has nowhere to hold the arrow, so it is never cut off.
    const limited = !searching && spec.heading !== undefined;
    const showAll = !limited || opened.has(spec.id);
    return {
        id: spec.id,
        heading: spec.heading,
        rows: showAll ? matching : matching.slice(0, ROW_LIMIT),
        canExpand: limited && matching.length > ROW_LIMIT,
        total: matching.length,
        emptyLine: matching.length === 0 ? spec.emptyLine : undefined,
    };
}

function sortRows(rows: readonly SectionRow[]): SectionRow[] {
    return [...rows].sort((left, right) => compareText(left.name, right.name));
}

function compareText(left: string, right: string): number {
    return left.toLowerCase().localeCompare(right.toLowerCase());
}

// A search finds the shown name and the raw id, so either spelling of a plugin reaches it.
function rowMatches(row: SectionRow, needle: string): boolean {
    if (needle.length === 0) return true;
    const rawId = row.type === "item" ? row.item.name : row.listing.id;
    return [row.name, rawId, row.description].some((text) => text.toLowerCase().includes(needle));
}
