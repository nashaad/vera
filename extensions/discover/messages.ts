export const DISCOVER_CHANNEL = "vera-discover-v1";

const MAX_MODEL_ID = 256;
const MAX_POST_MODELS = 500;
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

export interface DiscoverRequestModelList {
    readonly type: "request-model-list";
}

export interface DiscoverOnlyMine {
    readonly type: "only-mine";
    readonly value: boolean;
}

export interface DiscoverStopSharing {
    readonly type: "stop-sharing";
}

export interface DiscoverPostModels {
    readonly type: "post-models";
    readonly models: readonly string[];
}

export interface DiscoverOpenPost {
    readonly type: "open-post";
    readonly url: string;
}

export type DiscoverMessage = DiscoverSelect | DiscoverPick | DiscoverPost | DiscoverAddToChat | DiscoverRequestModelList | DiscoverOnlyMine | DiscoverStopSharing | DiscoverPostModels | DiscoverOpenPost;

function modelList(value: unknown): readonly string[] | undefined {
    if (!Array.isArray(value) || value.length > MAX_POST_MODELS) return undefined;
    const models: string[] = [];
    for (const model of value) {
        if (typeof model !== "string" || model.length === 0 || model.length > MAX_MODEL_ID) return undefined;
        if (!models.includes(model)) models.push(model);
    }
    return models;
}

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
    if (row.type === "request-model-list" && Object.keys(row).length === 2) return { type: row.type };
    if ((row.type === "pick" || row.type === "post") && Object.keys(row).length === 2) return { type: row.type };
    if (row.type === "stop-sharing" && Object.keys(row).length === 2) return { type: row.type };
    if (row.type === "only-mine" && Object.keys(row).length === 3 && typeof row.value === "boolean") return { type: row.type, value: row.value };
    if ((row.type === "select" || row.type === "add-to-chat") && Object.keys(row).length === 3
        && typeof row.model === "string" && row.model.length > 0 && row.model.length <= MAX_MODEL_ID) {
        return { type: row.type, model: row.model };
    }
    if (row.type === "select" && Object.keys(row).length === 4
        && typeof row.model === "string" && row.model.length > 0 && row.model.length <= MAX_MODEL_ID
        && typeof row.provider === "string" && row.provider.length > 0 && row.provider.length <= MAX_MODEL_ID) {
        return { type: row.type, model: row.model, provider: row.provider };
    }
    if (row.type === "post-models" && Object.keys(row).length === 3) {
        const models = modelList(row.models);
        if (models !== undefined) return { type: row.type, models };
    }
    if (row.type === "open-post" && Object.keys(row).length === 3 && httpsUrl(row.url)) {
        return { type: row.type, url: row.url };
    }
    return undefined;
}
