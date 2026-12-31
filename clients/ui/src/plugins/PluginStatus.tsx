import type { PluginListing } from "./catalog.ts";
import type { InstallState } from "./installState.ts";
import { itemName } from "./itemNames.ts";

// Why the page cannot offer a plain install or show the plugin as installed.
export function PluginStatus({ listing, state, onRetry }: {
    readonly listing: PluginListing;
    readonly state: InstallState;
    readonly onRetry: () => void;
}) {
    if (state.phase === "unavailable") {
        return <p className="catalog-note" data-plugin-status="unavailable">Installing {itemName(listing.name)} is available in the Vera desktop app.</p>;
    }
    if (state.phase === "failed") {
        return (
            <div className="catalog-note plugin-status" role="alert" data-plugin-status="failed" data-tone="danger">
                <span>{state.reason}</span>
                <button type="button" className="ghost-btn" data-plugin-state-retry onClick={onRetry}>Try again</button>
            </div>
        );
    }
    if (state.phase === "other") {
        return (
            <p className="catalog-note" data-plugin-status="other">
                A different plugin named {itemName(listing.id)} is installed. Remove it from Yours to install {itemName(listing.name)} from here.
            </p>
        );
    }
    return null;
}
