export const DISCOVER_CHANNEL = "vera-discover-v1";

const MAX_MODEL_ID = 256;
const MAX_URL = 2048;

export interface DiscoverSelect {
    readonly type: "select";
    readonly model: string;
    readonly provider?: string;
}

export interface DiscoverPick {
    readonly type: "pick";
}

export interface DiscoverPost {
    readonly type: "post";
}

export interface DiscoverAddToChat {
    readonly type: "add-to-chat";
    readonly model: string;
}

export interface DiscoverOpenPost {
    readonly type: "open-post";
    readonly url: string;
}

export type DiscoverMessage = DiscoverSelect | DiscoverPick | DiscoverPost | DiscoverAddToChat | DiscoverOpenPost;

function httpsUrl(value: unknown): value is string {
    if (typeof value !== "string" || value.length === 0 || value.length > MAX_URL) return false;
    try {
        return new URL(value).protocol === "https:";
    } catch {
        return false;
    }
}

export function parseDiscoverMessage(value: unknown): DiscoverMessage | undefined {
    if (typeof value !== "object" || value === null || Array.isArray(value)) return undefined;
    const row = value as Record<string, unknown>;
    if (row.channel !== DISCOVER_CHANNEL) return undefined;
    if ((row.type === "pick" || row.type === "post") && Object.keys(row).length === 2) return { type: row.type };
    if ((row.type === "select" || row.type === "add-to-chat") && Object.keys(row).length === 3
        && typeof row.model === "string" && row.model.length > 0 && row.model.length <= MAX_MODEL_ID) {
        return { type: row.type, model: row.model };
    }
    if (row.type === "select" && Object.keys(row).length === 4
        && typeof row.model === "string" && row.model.length > 0 && row.model.length <= MAX_MODEL_ID
        && typeof row.provider === "string" && row.provider.length > 0 && row.provider.length <= MAX_MODEL_ID) {
        return { type: row.type, model: row.model, provider: row.provider };
    }
    if (row.type === "open-post" && Object.keys(row).length === 3 && httpsUrl(row.url)) {
        return { type: row.type, url: row.url };
    }
    return undefined;
}
