import type { ProviderCatalog } from "../model/catalog-shape.ts";
import { EFFORT_LADDER } from "../model/effort-ladder.ts";
import { endpointRequest, providerEndpointUrl, responseContainsUrlSecrets } from "./endpoint-url.ts";
import { providerHttpReason } from "./http-error.ts";
import { modelNameFromId } from "../model/model-names.ts";

type CatalogModel = ProviderCatalog["models"][number];

const EFFORT_LABELS: Readonly<Record<string, string>> = {
    low: "Low",
    medium: "Medium",
    high: "High",
    xhigh: "Extra high",
    max: "Max",
};

function isObject(value: unknown): value is Record<string, unknown> {
    return typeof value === "object" && value !== null;
}

// Anthropic's list carries per-model effort support. Rows without a capabilities
// object stay unknown; a listed model with no supported effort is known to have none.
function listedModel(row: { id: string; display_name?: unknown; name?: unknown; capabilities?: unknown }, protocol: string): CatalogModel {
    const label = typeof row.display_name === "string" ? row.display_name
        : typeof row.name === "string" ? row.name : modelNameFromId(row.id);
    if (protocol !== "anthropic-messages" || !isObject(row.capabilities)) return { id: row.id, label, levels: [] };
    const effort = row.capabilities.effort;
    const supported = isObject(effort)
        ? EFFORT_LADDER.filter((level) => isObject(effort[level]) && effort[level].supported === true)
        : [];
    return {
        id: row.id,
        label,
        levels_known: true,
        levels: supported.map((level) => ({ id: level, label: EFFORT_LABELS[level] ?? level })),
    };
}

export function providerEndpointError(value: string): string | undefined {
    let url: URL;
    try { url = new URL(value); } catch { return "Not a valid URL"; }
    if (url.protocol !== "http:" && url.protocol !== "https:") return "Endpoint is not HTTP or HTTPS";
    return undefined;
}

export interface ReadModelCatalogOptions {
    readonly provider: string;
    readonly baseUrl: string;
    readonly endpointIdentity?: string;
    readonly protocol: string;
    readonly apiKey?: string;
    readonly fetch?: typeof fetch;
    readonly normalize?: (body: unknown) => ProviderCatalog;
}

// Reading a catalog produces discovery only. Callers persist it after a successful save.
export async function readModelCatalog(options: ReadModelCatalogOptions): Promise<ProviderCatalog> {
    const invalid = providerEndpointError(options.baseUrl);
    if (invalid !== undefined) throw new Error(invalid);
    const endpoint = providerEndpointUrl(options.baseUrl, "/models");
    const headers: Record<string, string> = options.protocol === "anthropic-messages"
        ? { "anthropic-version": "2023-06-01", ...(options.apiKey ? { "x-api-key": options.apiKey } : {}) }
        : options.apiKey ? { Authorization: `Bearer ${options.apiKey}` } : {};
    const models = new Map<string, ProviderCatalog["models"][number]>();
    let next: string | undefined = endpoint;
    const pages = new Set<string>();
    while (next !== undefined) {
        if (pages.has(next)) throw new Error("The host repeated a catalog page");
        pages.add(next);
        let response: Response;
        try {
            const init: RequestInit = { headers, signal: AbortSignal.timeout(15_000), redirect: "error" };
            const request = options.endpointIdentity === undefined ? { url: next, init } : endpointRequest(next, init);
            response = await (options.fetch ?? fetch)(request.url, request.init);
        } catch { throw new Error("No response from that host"); }
        if (!response.ok) {
            const reason = options.endpointIdentity === undefined ? await providerHttpReason(response) : undefined;
            throw new Error(`Catalog request returned HTTP ${response.status}${reason === undefined ? "" : `: ${reason}`}`);
        }
        let body: { data?: unknown; has_more?: boolean; last_id?: string };
        try { body = await response.json() as typeof body; } catch { throw new Error("The host returned an invalid model catalog"); }
        if (!Array.isArray(body.data)) throw new Error("The host returned an invalid model catalog");
        if (options.normalize !== undefined) {
            for (const model of options.normalize(body).models) models.set(model.id, model);
        } else for (const row of body.data) {
            if (typeof row?.id !== "string" || row.id.length === 0) continue;
            models.set(row.id, listedModel(row, options.protocol));
        }
        let following: string | undefined;
        if (options.protocol === "anthropic-messages" && body.has_more && body.last_id) {
            const url = new URL(endpoint);
            url.searchParams.set("after_id", body.last_id);
            following = url.toString();
        }
        if (following === next) throw new Error("The host repeated a catalog page");
        next = following;
    }
    const result = [...models.values()];
    if (options.endpointIdentity !== undefined && responseContainsUrlSecrets(result, options.baseUrl)) {
        throw new Error("Provider model catalog contains URL credentials");
    }
    return { schema_version: 2, provider: options.provider, endpoint: options.endpointIdentity ?? endpoint, fetched_at: new Date().toISOString(), models: result };
}
