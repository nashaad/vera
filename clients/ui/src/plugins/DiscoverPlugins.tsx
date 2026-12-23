import { BlocksIcon } from "../components/Icons.tsx";
import { pluginListings, type PluginListing } from "./catalog.ts";
import type { InstallState, InstallStates } from "./installState.ts";

interface DiscoverPluginsProps {
    readonly states: InstallStates;
    readonly installing: boolean;
    readonly onInstall: (listing: PluginListing) => void;
    readonly onOpen: (listing: PluginListing) => void;
}

// What the end of a row says or does for each thing Vera knows about the plugin.
function ListingAction({ listing, state, installing, onInstall, onRetry }: {
    readonly listing: PluginListing;
    readonly state: InstallState;
    readonly installing: boolean;
    readonly onInstall: () => void;
    readonly onRetry: () => void;
}) {
    switch (state.phase) {
        case "installed":
            return <span className="plugin-listing-status">Installed</span>;
        case "other":
            return <span className="plugin-listing-status">Different plugin installed</span>;
        case "unavailable":
            return <span className="plugin-listing-status">Available in the desktop app</span>;
        case "failed":
            return <button type="button" className="ghost-btn" data-plugin-state-retry onClick={onRetry}>Try again</button>;
        case "loading":
        case "absent":
            return (
                <button
                    type="button"
                    className="ghost-btn"
                    aria-label={`Install ${listing.name}`}
                    data-plugin-row-install
                    disabled={installing || state.phase === "loading"}
                    onClick={onInstall}
                >
                    Install
                </button>
            );
    }
}

export function DiscoverPlugins({ states, installing, onInstall, onOpen }: DiscoverPluginsProps) {
    const listings = pluginListings();
    if (listings.length === 0) return null;
    return (
        <section className="plugin-section" data-section="catalog">
            <h2 className="section-title">Plugins</h2>
            <ul className="plugins-grid">
                {listings.map((listing) => {
                    const state = states.stateOf(listing.id);
                    return (
                        <li key={listing.id} className="plugin-row plugin-listing" data-plugin-listing={listing.id} data-state={state.phase}>
                            <button type="button" className="plugin-row-main" onClick={() => onOpen(listing)}>
                                <span className="plugin-tile"><BlocksIcon /></span>
                                <span className="plugin-row-body">
                                    <span className="plugin-row-name">{listing.name}</span>
                                    <span className="plugin-row-desc">{listing.tagline}</span>
                                    {state.phase === "failed" ? <span className="plugin-row-meta" data-tone="danger">{state.reason}</span> : null}
                                </span>
                            </button>
                            <ListingAction
                                listing={listing}
                                state={state}
                                installing={installing}
                                onInstall={() => onInstall(listing)}
                                onRetry={states.reread}
                            />
                        </li>
                    );
                })}
            </ul>
        </section>
    );
}
