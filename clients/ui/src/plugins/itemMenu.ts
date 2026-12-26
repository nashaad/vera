import type { MenuEntry } from "../commands/menus.ts";
import { dirname } from "../customize/catalog.ts";
import type { DesktopBridge } from "../protocol/bridge.ts";
import type { InstalledPluginActions } from "./installedActions.ts";
import type { PluginItem } from "./items.ts";

const TRY = "plugins.try";
const REVEAL = "plugins.reveal";
const TOGGLE = "plugins.toggle";
const REMOVE = "plugins.remove";

export function revealLabel(bridge: DesktopBridge | undefined): string {
    return bridge?.platform === "darwin" ? "Show in Finder" : "Open folder";
}

export function revealItem(bridge: DesktopBridge, item: PluginItem): void {
    const path = item.source?.path;
    if (path !== undefined) void bridge.revealFolder(item.kind === "plugins" ? path : dirname(path));
}

interface RowMenuTargets {
    readonly bridge: DesktopBridge;
    // Set for a plugin or extension the window can turn off or remove.
    readonly changes: InstalledPluginActions | undefined;
    readonly onTry: (item: PluginItem) => void;
}

export function rowMenu(item: PluginItem, { bridge, changes, onTry }: RowMenuTargets): {
    readonly entries: readonly MenuEntry[];
    readonly run: (command: string) => void;
} {
    const entries: MenuEntry[] = [];
    if (item.kind === "skills" && !item.failed) entries.push({ kind: "item", label: "Try in a new chat", command: TRY });
    if (changes !== undefined) entries.push({ kind: "item", label: changes.off ? "Turn on" : "Turn off", command: TOGGLE });
    if (item.source?.path !== undefined) entries.push({ kind: "item", label: revealLabel(bridge), command: REVEAL });
    if (changes !== undefined) entries.push({ kind: "item", label: "Remove", command: REMOVE, danger: true });
    const run = (command: string): void => {
        if (command === TRY) onTry(item);
        else if (command === TOGGLE) changes?.onToggle();
        else if (command === REVEAL) revealItem(bridge, item);
        else if (command === REMOVE) changes?.onRemove();
    };
    return { entries, run };
}
