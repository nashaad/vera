export interface CatalogMcpServer {
    readonly name: string;
    readonly transport: string;
    readonly signIn: boolean;
}

export interface CatalogSkill {
    readonly name: string;
    readonly description: string;
}

export interface CatalogPrompt {
    readonly text: string;
    readonly accent: string;
}

export interface CatalogLinks {
    readonly website?: string;
    readonly privacy?: string;
    readonly terms?: string;
}

export interface PluginListing {
    readonly id: string;
    readonly name: string;
    readonly publisher: string;
    readonly tagline: string;
    readonly description: string;
    readonly category: string;
    readonly version: string;
    readonly capabilities: readonly string[];
    readonly app: {
        readonly name: string;
        readonly description: string;
    };
    readonly mcp: readonly CatalogMcpServer[];
    readonly skills: readonly CatalogSkill[];
    readonly prompts: readonly CatalogPrompt[];
    readonly links: CatalogLinks;
    readonly notice: string;
}

// The plugins this build lists. Each one needs a folder under `official` with a
// matching plugin.json, which the desktop build bundles (see
// clients/desktop/src/plugin-catalog.ts).
const BUILD_LISTINGS: readonly PluginListing[] = [];

let listings = BUILD_LISTINGS;

export function pluginListings(): readonly PluginListing[] {
    return listings;
}

// Lets a test supply listings; calling it with nothing restores the build's own.
export function setPluginListings(next: readonly PluginListing[] = BUILD_LISTINGS): void {
    listings = next;
}

export function catalogListing(id: string): PluginListing | undefined {
    return listings.find((listing) => listing.id === id);
}

export function listingSkills(listing: PluginListing): readonly CatalogSkill[] {
    return [...listing.skills].sort((left, right) => left.name.localeCompare(right.name));
}

export function listingNeedsSignIn(listing: PluginListing): boolean {
    return listing.mcp.some((entry) => entry.signIn);
}
