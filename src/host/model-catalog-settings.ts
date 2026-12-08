import type { ModelTurnSettings } from "../engine/model-settings.ts";
import type { ProviderCatalogState } from "../providers/catalog-state.ts";

export interface HostModelCatalogSettings extends ModelTurnSettings {
    readonly selectionCleared?: boolean;
    readonly providerCatalogs?: readonly ProviderCatalogState[];
    /** Which context ceiling `contextLimit` is: a coordinator's own or the global one. */
    readonly contextScope?: "coordinator" | "global";
}

export function providerCatalogsOf(settings: ModelTurnSettings | undefined): readonly ProviderCatalogState[] | undefined {
    if (settings === undefined || !("providerCatalogs" in settings) || !Array.isArray(settings.providerCatalogs)) return undefined;
    return settings.providerCatalogs.filter((row): row is ProviderCatalogState => typeof row?.id === "string" && typeof row.label === "string"
        && (row.refreshedAt === undefined || typeof row.refreshedAt === "string")
        && (row.lastAttempt === undefined || (row.lastAttempt !== null && typeof row.lastAttempt === "object"
            && typeof row.lastAttempt.at === "string" && row.lastAttempt.at.length > 0
            && (row.lastAttempt.outcome === "success" || row.lastAttempt.outcome === "failure")
            && typeof row.lastAttempt.hasSavedList === "boolean")));
}

export function modelSelectionCleared(settings: ModelTurnSettings | undefined): boolean {
    return settings !== undefined && "selectionCleared" in settings && settings.selectionCleared === true;
}
