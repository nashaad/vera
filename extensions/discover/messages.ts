export const DISCOVER_CHANNEL = "vera-discover-v1";

export interface DiscoverSelect {
    readonly type: "select";
    readonly model: string;
}

export interface DiscoverAddToChat {
    readonly type: "add-to-chat";
    readonly model: string;
}

export interface DiscoverRequestModelList {
    readonly type: "request-model-list";
}

export type DiscoverMessage = DiscoverSelect | DiscoverAddToChat | DiscoverRequestModelList;

export function parseDiscoverMessage(value: unknown): DiscoverMessage | undefined {
    if (typeof value !== "object" || value === null || Array.isArray(value)) return undefined;
    const row = value as Record<string, unknown>;
    if (row.channel !== DISCOVER_CHANNEL) return undefined;
    if (row.type === "request-model-list" && Object.keys(row).length === 2) return { type: row.type };
    if ((row.type === "select" || row.type === "add-to-chat") && Object.keys(row).length === 3
        && typeof row.model === "string" && row.model.length > 0 && row.model.length <= 256) {
        return { type: row.type, model: row.model };
    }
    return undefined;
}
