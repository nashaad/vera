import { useEffect, useId, useLayoutEffect, useRef, useState, type KeyboardEvent } from "react";
import { createPortal } from "react-dom";

import type { MenuEntry } from "../commands/menus.ts";
import { CheckIcon, QuoteIcon, RewindArrowIcon } from "../components/Icons.tsx";
import { useTabShown } from "./tab-context.tsx";

export interface ContextMenuProps {
    readonly entries: readonly MenuEntry[];
    readonly x: number;
    readonly y: number;
    // The trigger's top edge, so a menu that does not fit below can open above it.
    readonly anchorTop?: number;
    // "end" puts the menu's right edge at x, for a button near the right edge.
    readonly align?: "start" | "end";
    // A click outside only closes the menu, and so does scrolling the page under it.
    readonly modal?: boolean;
    readonly className?: string;
    readonly onRun: (command: string, args: unknown) => void;
    readonly onClose: () => void;
}

export interface MenuPosition {
    readonly x: number;
    readonly y: number;
}

const MENU_GAP = 4;

// Keeps a menu inside the window with a small edge margin. "end" aligns its right edge to x.
export function placeMenu(
    anchor: { readonly x: number; readonly y: number; readonly top?: number },
    size: { readonly width: number; readonly height: number },
    viewport: { readonly width: number; readonly height: number },
    align: "start" | "end" = "start",
    edge = 8,
): MenuPosition {
    const wantedX = align === "end" ? anchor.x - size.width : anchor.x;
    const maxX = Math.max(edge, viewport.width - size.width - edge);
    const maxY = Math.max(edge, viewport.height - size.height - edge);
    const x = Math.min(Math.max(wantedX, edge), maxX);
    let y = Math.min(Math.max(anchor.y, edge), maxY);
    if (anchor.top !== undefined && anchor.y + size.height > viewport.height - edge) {
        const above = anchor.top - size.height - MENU_GAP;
        if (above >= edge) y = above;
    }
    return { x, y };
}

function enabledIndexes(entries: readonly MenuEntry[]): number[] {
    const indexes: number[] = [];
    entries.forEach((entry, index) => {
        if (entry.kind === "item" && entry.disabled !== true) indexes.push(index);
    });
    return indexes;
}

export function ContextMenu({ entries, x, y, anchorTop, align = "start", modal = false, className, onRun, onClose }: ContextMenuProps) {
    const [container] = useState(() => document.activeElement?.closest(".sheet-scrim") ?? document.body);
    const descriptionId = useId();
    const ref = useRef<HTMLDivElement>(null);
    const [position, setPosition] = useState({ x, y });
    const [focused, setFocused] = useState<number | undefined>(() => enabledIndexes(entries)[0]);
    const hasChecks = entries.some((entry) => entry.kind === "item" && entry.checked !== undefined);
    const tabShown = useTabShown();

    // The menu is drawn outside its tab, so hiding the tab does not hide it.
    useEffect(() => {
        if (!tabShown) onClose();
    }, [tabShown, onClose]);

    // Keeps the menu inside the window and puts focus in it; focus goes back on close.
    useLayoutEffect(() => {
        const menu = ref.current;
        if (menu === null) return;
        const box = menu.getBoundingClientRect();
        setPosition(placeMenu(
            { x, y, ...(anchorTop === undefined ? {} : { top: anchorTop }) },
            { width: box.width, height: box.height },
            { width: window.innerWidth, height: window.innerHeight },
            align,
        ));
        const previous = document.activeElement;
        menu.focus();
        return () => {
            const focusMovedOn = document.activeElement !== menu && document.activeElement !== document.body;
            if (focusMovedOn) return;
            if (previous instanceof HTMLElement) previous.focus();
        };
    }, [x, y, anchorTop, align]);

    useEffect(() => {
        const away = (event: Event): void => {
            if (event.target instanceof Node && ref.current?.contains(event.target)) return;
            onClose();
        };
        // A modal menu's backdrop takes outside clicks, so the pointer never reaches the page.
        window.addEventListener(modal ? "scroll" : "pointerdown", away, true);
        window.addEventListener("blur", onClose);
        window.addEventListener("resize", onClose);
        // A sheet opened by a shortcut takes the focus, and a modal menu must not stay over it.
        if (modal) window.addEventListener("focusin", away);
        return () => {
            window.removeEventListener("focusin", away);
            window.removeEventListener(modal ? "scroll" : "pointerdown", away, true);
            window.removeEventListener("blur", onClose);
            window.removeEventListener("resize", onClose);
        };
    }, [modal, onClose]);

    // A menu taller than the window scrolls, so the item the arrow keys reach is brought into view.
    useEffect(() => {
        if (focused === undefined) return;
        ref.current?.querySelector<HTMLElement>('[data-focused="true"]')?.scrollIntoView({ block: "nearest" });
    }, [focused]);

    const move = (step: 1 | -1): void => {
        const indexes = enabledIndexes(entries);
        if (indexes.length === 0) return;
        const at = focused === undefined ? -1 : indexes.indexOf(focused);
        const next = at === -1
            ? (step === 1 ? 0 : indexes.length - 1)
            : (at + step + indexes.length) % indexes.length;
        setFocused(indexes[next]);
    };

    const activate = (index: number | undefined): void => {
        const entry = index === undefined ? undefined : entries[index];
        if (entry === undefined || entry.kind !== "item" || entry.disabled === true) return;
        onClose();
        onRun(entry.command, entry.args);
    };

    const onKeyDown = (event: KeyboardEvent): void => {
        if (event.key === "ArrowDown") move(1);
        else if (event.key === "ArrowUp") move(-1);
        else if (event.key === "Home") setFocused(enabledIndexes(entries)[0]);
        else if (event.key === "End") setFocused(enabledIndexes(entries).at(-1));
        else if (event.key === "Enter" || event.key === " ") activate(focused);
        else if (event.key === "Escape" || event.key === "Tab") onClose();
        else return;
        event.preventDefault();
        event.stopPropagation();
    };

    const menu = (
        <div
            ref={ref}
            className={className === undefined ? "menu" : `menu ${className}`}
            role="menu"
            aria-activedescendant={focused === undefined ? undefined : `${descriptionId}-item-${focused}`}
            tabIndex={-1}
            style={{ left: position.x, top: position.y }}
            onKeyDown={onKeyDown}
            onContextMenu={(event) => event.preventDefault()}
        >
            {entries.map((entry, index) => {
                if (entry.kind === "separator") {
                    return <div key={index} className="menu-separator" role="separator" />;
                }
                const disabled = entry.disabled === true;
                const checkable = entry.checked !== undefined;
                return (
                    <div
                        key={index}
                        id={`${descriptionId}-item-${index}`}
                        className="menu-item"
                        data-detail={entry.detail === undefined ? undefined : true}
                        data-danger={entry.danger}
                        role={checkable ? "menuitemcheckbox" : "menuitem"}
                        aria-checked={checkable ? entry.checked : undefined}
                        aria-disabled={disabled}
                        aria-describedby={entry.description === undefined ? undefined : `${descriptionId}-${index}`}
                        title={entry.title}
                        data-focused={focused === index}
                        onPointerMove={() => {
                            if (!disabled) setFocused(index);
                        }}
                        onClick={() => activate(index)}
                    >
                        {hasChecks || entry.icon !== undefined ? (
                            <span className="menu-check">
                                {entry.checked === true ? <CheckIcon /> : entry.icon === "quote" ? <QuoteIcon /> : entry.icon === "rewind" ? <RewindArrowIcon /> : null}
                            </span>
                        ) : null}
                        {entry.swatch === undefined ? null : <span className="menu-color-swatch" aria-hidden="true" style={{ background: entry.swatch }} />}
                        <span className="menu-label">
                            {entry.label}
                            {entry.detail === undefined ? null : <span className="menu-detail">{entry.detail}</span>}
                        </span>
                        {entry.hint === undefined ? null : <span className="menu-hint">{entry.hint}</span>}
                        {entry.description === undefined ? null : (
                            <span id={`${descriptionId}-${index}`} className="menu-item-description">{entry.description}</span>
                        )}
                    </div>
                );
            })}
        </div>
    );
    return createPortal(
        modal ? (
            <>
                <div className="menu-backdrop" onClick={onClose} onWheel={onClose} />
                {menu}
            </>
        ) : menu,
        container,
    );
}
