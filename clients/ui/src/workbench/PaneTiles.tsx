import { useState, type KeyboardEvent } from "react";
import { pageAt } from "../browser/address.ts";
import { BROWSER_CONTAINER, openAddressInTab } from "../browser/open.ts";
import { openPageServerAddress } from "../browser/page-server-address.ts";
import { useRecents, type RecentPage } from "../browser/recents.ts";
import { typedAddress } from "../browser/url.ts";
import type { ContentAreaId } from "../layout/model.ts";
import { ROUTE_PANE_KIND, SETTINGS_PANE_KIND } from "../pages/pane-route.ts";
import { usePageLinks } from "../pagepane/PageLinks.tsx";
import { GENERIC_PAGE_KIND, pageKindId, pagePathOfKind } from "../pagepane/kinds.ts";
import { openPageTabIn, pageTabFor } from "../pagepane/open.ts";
import { DISCOVER_PAGE_PATH } from "../../../../extensions/discover/placement.ts";
import { useDesktopFlags } from "../state/useDesktopFlags.ts";
import { canOpenTab } from "../layout/resolve.ts";
import { paneEntry } from "../registry/core.ts";
import { ContainerIcon } from "./ContainerIcon.tsx";
import { useWorkbench } from "./context.tsx";
import { containerShortcutKeys } from "./hints.ts";
import { moveRecentSelection, recentKey, selectedRecent } from "./pane-search.ts";

export function PaneTiles({ area = "rightPane", platform: suppliedPlatform }: { readonly area?: ContentAreaId; readonly platform?: string }) {
    const workbench = useWorkbench();
    const { layout, run, dispatch } = workbench;
    const { pageServer } = usePageLinks();
    const recents = useRecents();
    const flags = useDesktopFlags();
    const [query, setQuery] = useState("");
    const [focused, setFocused] = useState(false);
    const [selected, setSelected] = useState<string | undefined>(undefined);
    const platform = suppliedPlatform ?? window.veraDesktop?.platform ?? "";
    const needle = query.trim().toLowerCase();
    const matches = recents.filter((item) => (item.title.toLowerCase().includes(needle) || item.target.toLowerCase().includes(needle))
        && (item.kind === "browser" ? canOpenTab(layout, BROWSER_CONTAINER, area) : pageAt(item.target, pageServer?.pages ?? []) !== undefined));
    const address = canOpenTab(layout, BROWSER_CONTAINER, area) ? typedAddress(query) : undefined;
    const pick = (item: RecentPage): void => {
        if (openPageServerAddress(workbench, pageServer, item.target, area)) return;
        if (item.kind === "browser") void openAddressInTab(dispatch, item.target, area);
    };
    // A page kind's tile focuses the page's open tab; other tiles open a new tab.
    const pageOfTile = (container: string) => {
        const path = pagePathOfKind(container);
        return path === undefined ? undefined : (pageServer?.pages ?? []).find((page) => page.path === path);
    };
    const openTile = (container: string, command: string | undefined): void => {
        const page = pageOfTile(container);
        if (page !== undefined) openPageTabIn(workbench, page, page.path, area);
        else if (command === undefined) dispatch({ type: "openTab", container, area });
        else run(command, { area });
    };
    const onKeyDown = (event: KeyboardEvent<HTMLInputElement>): void => {
        if (event.key === "Escape") {
            event.preventDefault();
            setFocused(false);
            setSelected(undefined);
        } else if (event.key === "ArrowDown" || event.key === "ArrowUp") {
            event.preventDefault();
            setFocused(true);
            setSelected(moveRecentSelection(matches, selected, event.key === "ArrowDown" ? 1 : -1));
        } else if (event.key === "Enter") {
            const item = focused ? selectedRecent(matches, selected) : undefined;
            if (item !== undefined) { event.preventDefault(); pick(item); }
            else if (address !== undefined) {
                event.preventDefault();
                if (!openPageServerAddress(workbench, pageServer, query, area)) void openAddressInTab(dispatch, address, area);
            }
        }
    };
    return (
        <div className="pane-tiles" data-pane-tiles>
            <div className="pane-new-content">
                <div className="pane-new-search">
                    <input
                        aria-label="Search panes"
                        placeholder="Search panes or enter an address"
                        value={query}
                        onFocus={() => setFocused(true)}
                        onClick={() => setFocused(true)}
                        onBlur={() => setFocused(false)}
                        onKeyDown={onKeyDown}
                        onChange={(event) => {
                            setQuery(event.target.value);
                            setSelected(undefined);
                            setFocused(true);
                        }}
                    />
                    {focused && matches.length > 0 ? (
                        <div className="pane-new-results menu" role="listbox" aria-label="Recent pages">
                            {matches.map((item) => (
                                <button
                                    key={recentKey(item)}
                                    type="button"
                                    role="option"
                                    aria-selected={selected === recentKey(item)}
                                    data-focused={selected === recentKey(item)}
                                    className="menu-item pane-launcher-row"
                                    onMouseDown={(event) => event.preventDefault()}
                                    onMouseMove={() => setSelected(recentKey(item))}
                                    onClick={() => pick(item)}
                                >
                                    <span className="pane-launcher-title">{item.title}</span>
                                </button>
                            ))}
                        </div>
                    ) : null}
                </div>
                <h3>New</h3>
                <div className="pane-tiles-grid">
                    {layout.locations.rightPane.containers.filter((container) => container.id !== GENERIC_PAGE_KIND && container.id !== ROUTE_PANE_KIND && container.id !== SETTINGS_PANE_KIND && (container.id !== pageKindId(DISCOVER_PAGE_PATH) || flags.discover === "on") && paneEntry(container.id, container).title.toLowerCase().includes(needle)).map((container) => {
                        const keys = containerShortcutKeys(container.id, platform);
                        const entry = paneEntry(container.id, container);
                        const page = pageOfTile(container.id);
                        const pageIsOpen = page !== undefined && pageTabFor(layout, page.path) !== undefined;
                        const canOpen = canOpenTab(layout, container.id, area) || pageIsOpen;
                        return (
                            <button
                                key={container.id}
                                type="button"
                                className="pane-tile"
                                data-pane-tile={container.id}
                                disabled={!canOpen}
                                onClick={() => openTile(container.id, entry.command)}
                            >
                                <ContainerIcon name={entry.icon} className="pane-tile-icon" />
                                <span className="pane-tile-title">{entry.title}</span>
                                {keys.length === 0 ? null : (
                                    <span className="pane-tile-keys">
                                        {keys.map((key) => <kbd key={key} className="kbd">{key}</kbd>)}
                                    </span>
                                )}
                            </button>
                        );
                    })}
                </div>
            </div>
        </div>
    );
}
