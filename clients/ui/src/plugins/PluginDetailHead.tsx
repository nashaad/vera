import { useState } from "react";

import { CheckIcon, MoreIcon, PlusIcon } from "../components/Icons.tsx";
import type { MenuEntry } from "../commands/menus.ts";
import { ContextMenu } from "../workbench/ContextMenu.tsx";
import type { PluginListing } from "./catalog.ts";
import type { InstallState } from "./installState.ts";
import { ItemIcon } from "./ItemIcon.tsx";
import { itemName } from "./itemNames.ts";

interface PluginDetailHeadProps {
    readonly listing: PluginListing;
    readonly state: InstallState;
    readonly busy: boolean;
    readonly onInstall: () => void;
    readonly onToggle: () => void;
    readonly onRemove: () => void;
    readonly onOpenFolder: () => void;
}

function menuEntries(state: InstallState): readonly MenuEntry[] {
    if (state.phase !== "installed") return [];
    return [
        { kind: "item", label: state.record.enabled ? "Turn off" : "Turn on", command: "toggle" },
        { kind: "item", label: "Remove", command: "remove" },
        ...(state.record.installed_path === undefined ? [] : [
            { kind: "separator" as const },
            { kind: "item" as const, label: "Open folder", command: "reveal" },
        ]),
    ];
}

function installLabel(phase: InstallState["phase"]): string {
    if (phase === "loading") return "Checking…";
    if (phase === "installed") return "Installed";
    return "Install plugin";
}

export function PluginDetailHead({ listing, state, busy, onInstall, onToggle, onRemove, onOpenFolder }: PluginDetailHeadProps) {
    const [menu, setMenu] = useState<{ readonly x: number; readonly y: number } | undefined>(undefined);
    const entries = menuEntries(state);
    // With no answer to act on, PluginStatus explains instead.
    const installShown = state.phase !== "failed" && state.phase !== "unavailable";

    function run(command: string): void {
        setMenu(undefined);
        if (command === "toggle") onToggle();
        else if (command === "remove") onRemove();
        else if (command === "reveal") onOpenFolder();
    }

    return (
        <header className="plugin-detail-head">
            <ItemIcon name={listing.name} size="sheet" />
            <div className="plugin-detail-title">
                <h1>{itemName(listing.name)}</h1>
                <p>By {listing.publisher} • {listing.tagline}</p>
            </div>
            <div className="plugin-detail-actions">
                {entries.length === 0 ? null : (
                    <button
                        type="button"
                        className="catalog-row-action"
                        aria-label="More actions"
                        aria-haspopup="menu"
                        data-plugin-detail-menu
                        onClick={(event) => {
                            const box = event.currentTarget.getBoundingClientRect();
                            setMenu({ x: box.right - 8, y: box.bottom + 6 });
                        }}
                    >
                        <MoreIcon />
                    </button>
                )}
                {installShown ? (
                    <button
                        type="button"
                        className={state.phase === "installed" ? "plugin-installed" : "catalog-add"}
                        data-plugin-detail-install
                        disabled={busy || state.phase !== "absent"}
                        onClick={onInstall}
                    >
                        {state.phase === "installed" ? <CheckIcon /> : <PlusIcon />}
                        {installLabel(state.phase)}
                    </button>
                ) : null}
            </div>
            {menu === undefined ? null : (
                <ContextMenu entries={entries} x={menu.x} y={menu.y} align="end" onRun={run} onClose={() => setMenu(undefined)} />
            )}
        </header>
    );
}
