import listing from "../../../../examples/plugins/slack/listing.json";
import type { PluginCatalogId } from "../protocol/bridge.ts";

export interface SlackPrompt {
    readonly text: string;
    readonly accent: string;
}

export interface SlackSkill {
    readonly name: string;
    readonly description: string;
}

export interface SlackMcpServer {
    readonly name: string;
    readonly transport: string;
    readonly signIn: boolean;
}

export interface SlackListing {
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
    readonly mcp: readonly SlackMcpServer[];
    readonly skills: readonly SlackSkill[];
    readonly prompts: readonly SlackPrompt[];
    readonly links: {
        readonly website: string;
        readonly privacy: string;
        readonly terms: string;
    };
    readonly notice: string;
}

export const SLACK_CATALOG_ID: PluginCatalogId = "slack";
export const SLACK_PACKAGE_LABEL = "examples/plugins/slack";
export const SLACK_LISTING = listing as SlackListing;

// The listing carries the one-line skill text so the detail page can render before the package is installed.
// Installing still reads the package itself; this is display data only.
export function slackSkillRows(): readonly SlackSkill[] {
    return [...SLACK_LISTING.skills].sort((left, right) => left.name.localeCompare(right.name));
}
