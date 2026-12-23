import { useEffect, useId, useLayoutEffect, useRef, useState, type KeyboardEvent, type ReactNode, type RefObject } from "react";

import { ChevronDownIcon } from "../../components/Icons.tsx";
import { usePopoverPlacement } from "../../components/usePopoverPlacement.ts";
import { useArcDesktop } from "./ArcDesktop.tsx";

export interface ArcPickerChoice {
    status?: string;
    value: string;
    label: string;
    disabled?: boolean;
    title?: string;
}

export interface ArcPickerProps {
    value: string;
    display: string;
    label: string;
    accessibleLabel?: string;
    choices: readonly ArcPickerChoice[];
    onChange: (value: string) => void;
    disabled?: boolean;
    title?: string;
    selected?: boolean;
    footer?: ReactNode;
    heading?: string;
    icon?: ReactNode;
    choiceAction?: (choice: ArcPickerChoice) => ReactNode;
    initiallyOpen?: boolean;
    placementKey?: string | number;
    onOpenChange?: (open: boolean) => void;
    // Set while the button is replaced with focus on it, so its replacement takes the focus.
    focusHandover?: RefObject<boolean>;
}

const ROW = '[role="menuitemradio"]';
const ROW_ACTION = '.arc-saved-choice > [role="menuitem"]';

// Up, Down, Home and End move between rows and footer buttons, and pass over the action beside a row.
function itemAfterKey(menu: HTMLElement, key: string, focused: Element | null): HTMLButtonElement | undefined {
    const items = Array.from(menu.querySelectorAll<HTMLButtonElement>(`${ROW}, [role="menuitem"]`))
        .filter((item) => !item.disabled && !item.hidden && !item.matches(ROW_ACTION));
    const row = focused?.closest(".arc-saved-choice")?.querySelector(ROW) ?? focused;
    const index = items.findIndex((item) => item === row);
    if (key === "Home") return items[0];
    if (key === "End") return items.at(-1);
    if (key === "ArrowDown") return items[(index + 1) % items.length];
    return items.at(index < 0 ? -1 : index - 1);
}

// Right moves from a row to the action beside it, and Left moves back.
function itemBeside(key: string, focused: Element | null): HTMLButtonElement | null | undefined {
    return focused?.closest(".arc-saved-choice")?.querySelector<HTMLButtonElement>(key === "ArrowRight" ? ROW_ACTION : ROW);
}

export function ArcPicker({ value, display, label, accessibleLabel, choices, onChange, disabled, title, selected = value !== "", footer, heading, icon, choiceAction, initiallyOpen, placementKey, onOpenChange, focusHandover }: ArcPickerProps) {
    const desktop = useArcDesktop();
    const [open, setOpen] = useState(initiallyOpen ?? false);
    const valueId = useId();
    const root = useRef<HTMLDivElement>(null);
    const trigger = useRef<HTMLButtonElement>(null);
    const menu = useRef<HTMLDivElement>(null);
    const placed = usePopoverPlacement(open, root, placementKey);
    const shownValues = choices.map((choice) => choice.value).join("\n");

    function changeOpen(next: boolean) {
        setOpen(next);
        onOpenChange?.(next);
    }

    function focusChosenRow() {
        const enabled = menu.current?.querySelectorAll<HTMLButtonElement>('[role="menuitemradio"]:not(:disabled):not([hidden])');
        const checked = Array.from(enabled ?? []).find((item) => item.getAttribute("aria-checked") === "true");
        (checked ?? enabled?.[0] ?? menu.current)?.focus();
    }

    useLayoutEffect(() => {
        if (open) focusChosenRow();
    }, [open]);

    // Rows that load after the menu opens take the focus the empty menu was holding.
    useLayoutEffect(() => {
        if (open && document.activeElement === menu.current) focusChosenRow();
    }, [open, shownValues]);

    useLayoutEffect(() => {
        const button = trigger.current;
        if (!focusHandover || !button) return undefined;
        if (focusHandover.current && button.closest("[hidden]") === null) {
            focusHandover.current = false;
            button.focus();
        }
        return () => {
            if (document.activeElement === button) focusHandover.current = true;
        };
    }, [focusHandover]);

    useEffect(() => {
        if (!open) return undefined;
        const outside = (event: MouseEvent) => {
            if (event.target instanceof Node && !root.current?.contains(event.target)) {
                setOpen(false);
                onOpenChange?.(false);
            }
        };
        document.addEventListener("mousedown", outside);
        return () => document.removeEventListener("mousedown", outside);
    }, [open, onOpenChange]);

    function onKeyDown(event: KeyboardEvent<HTMLDivElement>) {
        if (!open || !menu.current) return;
        const leavingBackwards = event.key === "Tab" && event.shiftKey && event.target !== trigger.current;
        if (event.key === "Escape" || leavingBackwards) {
            event.preventDefault();
            event.stopPropagation();
            changeOpen(false);
            trigger.current?.focus();
        } else if ((event.key === "Enter" || event.key === " ") && event.target instanceof HTMLButtonElement
            && event.target.getAttribute("role") === "menuitemradio") {
            event.preventDefault();
            event.target.click();
        } else if (["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key)) {
            event.preventDefault();
            itemAfterKey(menu.current, event.key, document.activeElement)?.focus();
        } else if (event.key === "ArrowRight" || event.key === "ArrowLeft") {
            event.preventDefault();
            itemBeside(event.key, document.activeElement)?.focus();
        }
    }

    return <div ref={root} onKeyDown={onKeyDown} onBlur={(event) => {
        if (open && (!(event.relatedTarget instanceof Node) || !event.currentTarget.contains(event.relatedTarget))) changeOpen(false);
    }}>
        <button ref={trigger} type="button" className={desktop ? "ghost-btn arc-picker-trigger" : "filter-pill"} data-selected={selected} aria-label={accessibleLabel ?? label} aria-describedby={display === label ? undefined : valueId} aria-haspopup="menu" aria-expanded={open}
            disabled={disabled} title={title ?? (desktop ? display : undefined)} onClick={() => changeOpen(!open)}>{icon}<span id={valueId}>{display}</span>{desktop ? <ChevronDownIcon /> : null}</button>
        {open ? <div ref={menu} tabIndex={-1} className="folder-menu folder-menu-narrow arc-epic-menu" role="menu" aria-label={`${label} choices`}
            data-popover="below-start" style={placed}>
            {heading && <h3>{heading}</h3>}
            {choices.map((choice) => { const option = <button key={choice.value} type="button" role="menuitemradio" className="folder-item" tabIndex={-1}
                aria-checked={choice.value === value} data-status={choice.status} disabled={choice.disabled} title={choice.title} onClick={() => {
                    changeOpen(false);
                    onChange(choice.value);
                    trigger.current?.focus();
                }}>{choice.status && <span className="arc-status" aria-hidden="true" />}{choice.label}</button>;
                return choiceAction ? <div className="arc-saved-choice" key={choice.value}>{option}{choiceAction(choice)}</div> : option;
            })}
            {footer}
        </div> : null}
    </div>;
}
