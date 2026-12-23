import { ContextMenu } from "../workbench/ContextMenu.tsx";
import { dirname } from "../customize/catalog.ts";
import type { DesktopBridge } from "../protocol/bridge.ts";
import type { MenuEntry } from "../commands/menus.ts";
import { pluginEditorPath, pluginOrigin, type PluginItem } from "./items.ts";

// The changes the window can make to an installed plugin package.
export interface InstalledPluginActions {
    readonly off: boolean;
    readonly onToggle: () => void;
    readonly onRemove: () => void;
}

export interface PluginMenuProps {
    readonly item: PluginItem;
    readonly x: number;
    readonly y: number;
    readonly onClose: () => void;
    // Given for an installed plugin's row.
    readonly installed?: InstalledPluginActions;
}

const OPEN_EDITOR = "plugins.openEditor";
const REVEAL = "plugins.reveal";
const COPY_MARKDOWN = "plugins.copyMarkdown";
const COPY_PATH = "plugins.copyPath";
const TOGGLE = "plugins.toggle";
const REMOVE = "plugins.remove";

function desktopBridge(): DesktopBridge | undefined {
    return typeof window === "undefined" ? undefined : window.veraDesktop;
}

export function PluginMenu({ item, x, y, onClose, installed }: PluginMenuProps) {
    const bridge = desktopBridge();
    const path = item.source?.path;
    const editorPath = pluginEditorPath(item);
    const content = item.source?.content ?? "";
    const entries: readonly MenuEntry[] = [
        ...(item.kind === "plugins" || pluginOrigin(item) !== undefined ? [] : [
            { kind: "item" as const, label: "Open in editor", command: OPEN_EDITOR, disabled: bridge === undefined || editorPath === undefined },
        ]),
        {
            kind: "item",
            label: bridge?.platform === "darwin" ? "Show in Finder" : "Open folder",
            command: REVEAL,
            disabled: bridge === undefined || path === undefined,
        },
        ...(item.kind === "plugins" ? [] : [
            { kind: "item" as const, label: "Copy Markdown", command: COPY_MARKDOWN, disabled: content.length === 0 },
            { kind: "separator" as const },
        ]),
        { kind: "item", label: "Copy path", command: COPY_PATH, disabled: path === undefined },
        ...(installed === undefined ? [] : [
            { kind: "separator" as const },
            { kind: "item" as const, label: installed.off ? "Turn on" : "Turn off", command: TOGGLE },
            { kind: "item" as const, label: "Remove", command: REMOVE },
        ]),
    ];
    const run = (command: string): void => {
        if (command === TOGGLE) {
            installed?.onToggle();
        } else if (command === REMOVE) {
            installed?.onRemove();
        } else if (command === OPEN_EDITOR && editorPath !== undefined) {
            void bridge?.openFile(editorPath);
        } else if (command === REVEAL && path !== undefined) {
            void bridge?.revealFolder(item.kind === "plugins" ? path : dirname(path));
        } else if (command === COPY_MARKDOWN) {
            void navigator.clipboard.writeText(content);
        } else if (command === COPY_PATH && path !== undefined) {
            void navigator.clipboard.writeText(path);
        }
    };
    return <ContextMenu entries={entries} x={x} y={y} onRun={run} onClose={onClose} />;
}
