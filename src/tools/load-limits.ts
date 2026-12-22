/** How much of the context load_tools may fill, in estimated tokens. */
const SESSION_LIMIT_TOKENS = 24_000;
const GROUP_LIMIT_TOKENS = 8_000;

export interface LoadLimits {
    /** Everything load_tools has put in the current context. */
    readonly session: number;
    /** One group loaded whole. */
    readonly group: number;
    /** One list of a group's tools. */
    readonly list: number;
}

export function loadLimits(contextWindow: number | undefined): LoadLimits {
    const session = contextWindow === undefined
        ? SESSION_LIMIT_TOKENS
        : Math.min(SESSION_LIMIT_TOKENS, Math.floor(contextWindow / 4));
    const group = Math.min(GROUP_LIMIT_TOKENS, session);
    return { session, group, list: Math.floor(group / 2) };
}
