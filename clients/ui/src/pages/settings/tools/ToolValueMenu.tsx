import { useEffect, useRef, useState, type KeyboardEvent } from "react";

import { ChevronDownIcon } from "../../../components/Icons.tsx";
import { usePopoverPlacement } from "../../../components/usePopoverPlacement.ts";

export interface MenuChoice<T extends string> {
    readonly value: T;
    readonly label: string;
}

export interface ToolValueMenuProps<T extends string> {
    readonly label: string;
    readonly buttonText: string;
    readonly choices: readonly MenuChoice<T>[];
    /** The choice to mark. Nothing is marked when the value matches no choice. */
    readonly checked: T | undefined;
    readonly disabled?: boolean;
    readonly onPick: (value: T) => void;
}

function menuItems(menu: HTMLElement | null): HTMLButtonElement[] {
    if (menu === null) return [];
    return [...menu.querySelectorAll<HTMLButtonElement>("[role=\"menuitemradio\"]:not(:disabled)")];
}

// Opens with the checked item focused. Arrow keys move, Escape and a pick return focus to the button.
export function ToolValueMenu<T extends string>({ label, buttonText, choices, checked, disabled = false, onPick }: ToolValueMenuProps<T>) {
    const [open, setOpen] = useState(false);
    const root = useRef<HTMLDivElement>(null);
    const button = useRef<HTMLButtonElement>(null);
    const menu = useRef<HTMLDivElement>(null);
    const placed = usePopoverPlacement(open, root);

    useEffect(() => {
        if (!open) return undefined;
        const items = menuItems(menu.current);
        const start = items.find((item) => item.getAttribute("aria-checked") === "true") ?? items[0];
        start?.focus();
        const onPointer = (event: MouseEvent): void => {
            if (root.current !== null && event.target instanceof Node && !root.current.contains(event.target)) setOpen(false);
        };
        document.addEventListener("mousedown", onPointer);
        return () => document.removeEventListener("mousedown", onPointer);
    }, [open]);

    const close = (returnFocus: boolean): void => {
        setOpen(false);
        if (returnFocus) button.current?.focus();
    };

    const moveFocus = (step: number): void => {
        const items = menuItems(menu.current);
        if (items.length === 0) return;
        const at = items.indexOf(document.activeElement as HTMLButtonElement);
        items[at < 0 ? 0 : (at + step + items.length) % items.length]?.focus();
    };

    const onMenuKey = (event: KeyboardEvent<HTMLDivElement>): void => {
        if (event.key === "Escape") {
            event.preventDefault();
            close(true);
        } else if (event.key === "Tab") {
            close(false);
        } else if (event.key === "ArrowDown" || event.key === "ArrowUp") {
            event.preventDefault();
            moveFocus(event.key === "ArrowDown" ? 1 : -1);
        }
    };

    const onButtonKey = (event: KeyboardEvent<HTMLButtonElement>): void => {
        if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
        event.preventDefault();
        if (!open) setOpen(true);
    };

    return (
        <div className="tools-menu-anchor" ref={root}>
            <button
                ref={button}
                type="button"
                className="tools-menu-button"
                aria-label={`${label}: ${buttonText}`}
                aria-haspopup="menu"
                aria-expanded={open}
                disabled={disabled}
                onClick={() => setOpen(!open)}
                onKeyDown={onButtonKey}
            >
                <span>{buttonText}</span>
                <ChevronDownIcon />
            </button>
            {open ? (
                <div ref={menu} role="menu" aria-label={label} className="tools-menu" data-popover="below-end" style={placed} onKeyDown={onMenuKey}>
                    {choices.map((choice) => {
                        const marked = choice.value === checked;
                        return (
                            <button
                                key={choice.value}
                                type="button"
                                role="menuitemradio"
                                aria-checked={marked}
                                className="tools-menu-item"
                                onClick={() => {
                                    close(true);
                                    onPick(choice.value);
                                }}
                            >
                                <span className="tools-menu-check" aria-hidden="true">{marked ? "✓" : ""}</span>
                                {choice.label}
                            </button>
                        );
                    })}
                </div>
            ) : null}
        </div>
    );
}
