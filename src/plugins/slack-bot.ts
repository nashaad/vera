import { existsSync, rmSync } from "node:fs";
import { join } from "node:path";

import {
    extensionDataDirectoryIn,
    veraMachineDirectoryIn,
} from "../profile-paths.ts";
import {
    readPrivateJson,
    withPrivateFileLock,
    writePrivateJson,
} from "../store/private-json.ts";

/**
 * Credentials for Vera's own Slack bot identity (the channel half). They are
 * kept apart from the user OAuth token in `vera.mcp` because they belong to
 * the app installation, not to the person signed in.
 */
export const SLACK_BOT_EXTENSION_ID = "slack-bot";
const TOKENS_FILE = "tokens.json";

export interface SlackBotTokens {
    readonly botToken: string;
    readonly appToken: string;
    readonly savedAt: string;
}

export interface SlackBotTokenInput {
    readonly botToken: unknown;
    readonly appToken: unknown;
}

export type SlackBotTokenValidation =
    | { readonly ok: true; readonly botToken: string; readonly appToken: string }
    | { readonly ok: false; readonly reason: string };

export interface SlackBotStatus {
    readonly configured: boolean;
    /** Last four characters only, so the page can say which bot is saved. */
    readonly botTokenHint?: string;
    readonly savedAt?: string;
}

export function slackBotTokenStoreDirectory(veraHome: string): string {
    return extensionDataDirectoryIn(
        veraMachineDirectoryIn(veraHome),
        SLACK_BOT_EXTENSION_ID,
    );
}

export function slackBotTokensPath(veraHome: string): string {
    return join(slackBotTokenStoreDirectory(veraHome), TOKENS_FILE);
}

export function validateSlackBotTokens(
    input: SlackBotTokenInput,
): SlackBotTokenValidation {
    if (typeof input.botToken !== "string" || typeof input.appToken !== "string") {
        return { ok: false, reason: "Enter both the bot token and the app token." };
    }
    const botToken = input.botToken.trim();
    const appToken = input.appToken.trim();
    if (botToken.length === 0 || botToken.length > 512 || !/^xoxb-[A-Za-z0-9-]+$/.test(botToken)) {
        return {
            ok: false,
            reason: "The bot token must be the Bot User OAuth Token that starts with xoxb-.",
        };
    }
    if (appToken.length === 0 || appToken.length > 512 || !/^xapp-[A-Za-z0-9-]+$/.test(appToken)) {
        return {
            ok: false,
            reason: "The app token must be the app-level token that starts with xapp-.",
        };
    }
    return { ok: true, botToken, appToken };
}

export function readSlackBotTokens(
    veraHome: string,
): SlackBotTokens | undefined {
    const value = readPrivateJson<Record<string, unknown>>(
        slackBotTokensPath(veraHome),
    );
    if (value === undefined) return undefined;
    const { botToken, appToken, savedAt } = value;
    if (
        typeof botToken !== "string"
        || typeof appToken !== "string"
        || !/^xoxb-/.test(botToken)
        || !/^xapp-/.test(appToken)
    ) {
        return undefined;
    }
    return {
        botToken,
        appToken,
        savedAt: typeof savedAt === "string" ? savedAt : "",
    };
}

export function writeSlackBotTokens(
    veraHome: string,
    input: SlackBotTokenInput,
): { readonly ok: true; readonly tokens: SlackBotTokens } | { readonly ok: false; readonly reason: string } {
    const checked = validateSlackBotTokens(input);
    if (!checked.ok) return checked;
    const tokens: SlackBotTokens = {
        botToken: checked.botToken,
        appToken: checked.appToken,
        savedAt: new Date().toISOString(),
    };
    const path = slackBotTokensPath(veraHome);
    withPrivateFileLock(path, () => {
        writePrivateJson(path, tokens);
    });
    return { ok: true, tokens };
}

export function clearSlackBotTokens(veraHome: string): boolean {
    const path = slackBotTokensPath(veraHome);
    return withPrivateFileLock(path, () => {
        if (!existsSync(path)) return false;
        rmSync(path, { force: true });
        return true;
    });
}

export function slackBotStatus(veraHome: string): SlackBotStatus {
    const tokens = readSlackBotTokens(veraHome);
    if (tokens === undefined) return { configured: false };
    return {
        configured: true,
        botTokenHint: tokens.botToken.slice(-4),
        ...(tokens.savedAt.length === 0 ? {} : { savedAt: tokens.savedAt }),
    };
}
