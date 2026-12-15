import type { PluginCatalogId } from "../protocol/bridge.ts";
import slackListing from "../../../../examples/plugins/slack/listing.json";
import deepwikiListing from "../../../../examples/plugins/deepwiki/listing.json";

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
    readonly id: PluginCatalogId;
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

export const PLUGIN_CATALOG: Readonly<Record<PluginCatalogId, PluginListing>> = {
    slack: slackListing as PluginListing,
    deepwiki: deepwikiListing as PluginListing,
};

export const PLUGIN_LISTINGS: readonly PluginListing[] = [
    PLUGIN_CATALOG.slack,
    PLUGIN_CATALOG.deepwiki,
];

export function catalogListing(id: string): PluginListing | undefined {
    return (PLUGIN_CATALOG as Readonly<Record<string, PluginListing | undefined>>)[id];
}

export function listingSkills(listing: PluginListing): readonly CatalogSkill[] {
    return [...listing.skills].sort((left, right) => left.name.localeCompare(right.name));
}

export function listingNeedsSignIn(listing: PluginListing): boolean {
    return listing.mcp.some((entry) => entry.signIn);
}
