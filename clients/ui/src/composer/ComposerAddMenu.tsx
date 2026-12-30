import { useCallback, useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent, type ReactNode, type RefObject } from "react";

import { BlocksIcon, ChevronRightIcon, CodeIcon, FileIcon, FolderIcon, HandIcon, PlusIcon, type IconProps } from "../components/Icons.tsx";
import { usePopoverPlacement } from "../components/usePopoverPlacement.ts";
import { uiPlatform } from "../session/windows-paths.ts";
import { placeMenu } from "../workbench/ContextMenu.tsx";
import type { PermissionControl } from "./permissionControl.ts";
import { PluginsSubmenu, type PluginsSubmenuProps } from "./PluginsSubmenu.tsx";
import { useMenuDismiss } from "./useMenuDismiss.ts";

export type AddPanel = "closed" | "menu" | "plugins" | "permission";

export interface ComposerAddMenuProps {
    readonly panel: AddPanel;
    readonly onPanel: (panel: AddPanel) => void;
    readonly onAttach: () => void;
    readonly attachDisabled: boolean;
    // Absent when the host cannot give a session extra folders.
    readonly folder?: { readonly onAdd: () => void; readonly disabled: boolean; readonly title?: string | undefined } | undefined;
    readonly slash: { readonly onStart: () => void; readonly disabled: boolean };
    readonly plugins: PluginsSubmenuProps;
    readonly permission: PermissionControl;
    // Where focus goes back to when the menu is closed from the keyboard or by a choice.
    readonly input: RefObject<HTMLTextAreaElement | null>;
}

const ITEMS = '[role^="menuitem"]:not(:disabled)';

export function isAttachShortcut(event: KeyboardEvent, platform = uiPlatform()): boolean {
    const command = platform === "darwin" ? event.metaKey && !event.ctrlKey : event.ctrlKey && !event.metaKey;
    return command && !event.shiftKey && !event.altKey && event.key.toLowerCase() === "u";
}

export function attachShortcutLabel(platform = uiPlatform()): string {
    return platform === "darwin" ? "⌘U" : "Ctrl+U";
}

// The composer's "+" button and everything it can add to a message or change about the session.
export function ComposerAddMenu({ panel, onPanel, onAttach, attachDisabled, folder, slash, plugins, permission, input }: ComposerAddMenuProps) {
    const open = panel !== "closed";
    const root = useRef<HTMLDivElement>(null);
    const menu = useRef<HTMLDivElement>(null);
    const submenu = useRef<HTMLDivElement>(null);
    const close = useCallback(() => onPanel("closed"), [onPanel]);
    useMenuDismiss(open, root, close);
    // The submenu last shown, so leaving it puts focus back on its row.
    const lastSubmenu = useRef<AddPanel>("closed");
    const placed = usePopoverPlacement(open, root);
    const submenuStyle = useSubmenuPlace(panel, menu, submenu, placed);

    useEffect(() => {
        if (panel === "menu") {
            const from = menu.current?.querySelector<HTMLElement>(`[data-submenu="${lastSubmenu.current}"]`);
            (from ?? menu.current?.querySelector<HTMLElement>(ITEMS))?.focus();
        }
        if (panel === "permission") submenu.current?.querySelector<HTMLElement>(ITEMS)?.focus();
        lastSubmenu.current = panel === "plugins" || panel === "permission" ? panel : "closed";
    }, [panel]);

    const choose = (action: () => void): void => {
        close();
        action();
    };

    const onKeyDown = (event: KeyboardEvent<HTMLDivElement>): void => {
        if (open && !attachDisabled && isAttachShortcut(event)) {
            event.preventDefault();
            choose(onAttach);
            return;
        }
        const inSubmenu = submenu.current?.contains(event.target as Node) === true;
        if (event.key === "Escape") {
            if (!inSubmenu) {
                input.current?.focus();
                return;
            }
            // Only the submenu closes, so the press must not reach the listener that closes the menu.
            event.stopPropagation();
            onPanel("menu");
            return;
        }
        if (event.key === "ArrowLeft" && inSubmenu && (event.target as HTMLElement).tagName !== "INPUT") {
            event.preventDefault();
            onPanel("menu");
            return;
        }
        if (event.key === "ArrowRight" && (event.target as HTMLElement).getAttribute("aria-haspopup") === "menu") {
            event.preventDefault();
            (event.target as HTMLElement).click();
            return;
        }
        if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
        const container = inSubmenu ? submenu.current : menu.current;
        const items = [...container?.querySelectorAll<HTMLElement>(ITEMS) ?? []];
        if (items.length === 0) return;
        event.preventDefault();
        const at = items.indexOf(event.target as HTMLElement);
        const step = event.key === "ArrowDown" ? 1 : -1;
        // From outside the rows, as from a search field, Down enters at the top and Up at the bottom.
        const next = at === -1 && step === -1 ? items.length - 1 : (at + step + items.length) % items.length;
        items[next]!.focus();
    };

    return (
        <div className="add-menu-anchor" ref={root} onKeyDown={onKeyDown}>
            <button
                type="button"
                className="round-button"
                title="Add"
                aria-label="Add"
                aria-haspopup="menu"
                aria-expanded={open}
                onClick={() => onPanel(open ? "closed" : "menu")}
            >
                <PlusIcon className="round-icon" />
            </button>
            {open ? (
                <div className="menu add-menu" role="menu" ref={menu} data-popover="above-start" style={placed}>
                    <Row Icon={FileIcon} label="Add files or photos" disabled={attachDisabled} onSelect={() => choose(onAttach)}>
                        <span className="add-menu-hint">{attachShortcutLabel()}</span>
                    </Row>
                    {folder === undefined ? null : (
                        <Row Icon={FolderIcon} label="Add folder" disabled={folder.disabled} title={folder.title} onSelect={() => choose(folder.onAdd)} />
                    )}
                    <Row Icon={CodeIcon} label="Slash commands" disabled={slash.disabled} onSelect={() => choose(slash.onStart)} />
                    <SubmenuRow Icon={BlocksIcon} label="Plugins" submenu="plugins" expanded={panel === "plugins"} disabled={false} onSelect={() => onPanel("plugins")} />
                    <SubmenuRow Icon={HandIcon} label="Permission mode" submenu="permission" expanded={panel === "permission"} disabled={permission.disabled} title={permission.title} onSelect={() => onPanel("permission")}>
                        <span className="add-menu-hint add-menu-current">{permission.current}</span>
                    </SubmenuRow>
                </div>
            ) : null}
            {panel === "plugins" || panel === "permission" ? (
                <div className="add-submenu" ref={submenu} style={submenuStyle}>
                    {panel === "plugins" ? <PluginsSubmenu {...plugins} onDone={close} /> : permission.menu()}
                </div>
            ) : null}
        </div>
    );
}

interface RowProps {
    readonly Icon: (props: IconProps) => ReactNode;
    readonly label: string;
    readonly disabled: boolean;
    readonly title?: string | undefined;
    readonly onSelect: () => void;
    readonly children?: ReactNode;
}

function Row({ Icon, label, disabled, title, onSelect, children }: RowProps) {
    return (
        <button type="button" role="menuitem" className="menu-item add-menu-item" disabled={disabled} title={title} onClick={onSelect}>
            <Icon className="add-menu-icon" />
            <span className="add-menu-label">{label}</span>
            {children}
        </button>
    );
}

function SubmenuRow({ submenu, expanded, children, Icon, label, disabled, title, onSelect }: RowProps & { readonly submenu: AddPanel; readonly expanded: boolean }) {
    return (
        <button type="button" role="menuitem" data-submenu={submenu} aria-haspopup="menu" aria-expanded={expanded} className="menu-item add-menu-item" disabled={disabled} title={title} onClick={onSelect}>
            <Icon className="add-menu-icon" />
            <span className="add-menu-label">{label}</span>
            {children}
            <ChevronRightIcon className="add-menu-chevron" />
        </button>
    );
}

// The submenu sits beside the menu, on the right when it fits and on the left otherwise, inside the window.
function useSubmenuPlace(panel: AddPanel, menu: RefObject<HTMLDivElement | null>, submenu: RefObject<HTMLDivElement | null>, menuPlace: unknown) {
    const [style, setStyle] = useState<{ left: number; top: number } | undefined>(undefined);
    useLayoutEffect(() => {
        const beside = menu.current;
        const node = submenu.current;
        if (beside === null || node === null) return undefined;
        const place = (): void => {
            const anchor = beside.getBoundingClientRect();
            const row = beside.querySelector('[aria-expanded="true"]')?.getBoundingClientRect() ?? anchor;
            const size = { width: node.offsetWidth, height: node.offsetHeight };
            const viewport = { width: window.innerWidth, height: window.innerHeight };
            const fitsRight = anchor.right + size.width <= viewport.width;
            const x = fitsRight ? anchor.right : anchor.left - size.width;
            const { x: left, y: top } = placeMenu({ x, y: row.top }, size, viewport);
            setStyle({ left, top });
        };
        place();
        if (typeof ResizeObserver === "undefined") return undefined;
        const resized = new ResizeObserver(place);
        resized.observe(node);
        return () => resized.disconnect();
    }, [panel, menu, submenu, menuPlace]);
    return style;
}
