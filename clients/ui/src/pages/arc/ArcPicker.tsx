import { useEffect, useId, useLayoutEffect, useRef, useState, type KeyboardEvent, type ReactNode } from "react";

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
}

export function ArcPicker({ value, display, label, accessibleLabel, choices, onChange, disabled, title, selected = value !== "", footer, heading, icon, choiceAction, initiallyOpen, placementKey, onOpenChange }: ArcPickerProps) {
    const desktop = useArcDesktop();
    const [open, setOpen] = useState(initiallyOpen ?? false);
    const valueId = useId();
    const root = useRef<HTMLDivElement>(null);
    const trigger = useRef<HTMLButtonElement>(null);
    const menu = useRef<HTMLDivElement>(null);
    const placed = usePopoverPlacement(open, root, placementKey);

    function changeOpen(next: boolean) {
        setOpen(next);
        onOpenChange?.(next);
    }

    useLayoutEffect(() => {
        if (!open) return;
        const enabled = menu.current?.querySelectorAll<HTMLButtonElement>('[role="menuitemradio"]:not(:disabled):not([hidden])');
        const checked = Array.from(enabled ?? []).find((item) => item.getAttribute("aria-checked") === "true");
        (checked ?? enabled?.[0] ?? menu.current)?.focus();
    }, [open]);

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
        if (event.key === "Escape") {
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
            const buttons = Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>(':is([role="menuitemradio"], [role="menuitem"]):not(:disabled):not([hidden])'));
            if (buttons.length === 0) return;
            const index = buttons.indexOf(document.activeElement as HTMLButtonElement);
            const next = event.key === "Home" ? 0 : event.key === "End" ? buttons.length - 1
                : index < 0 ? (event.key === "ArrowDown" ? 0 : buttons.length - 1)
                    : (index + (event.key === "ArrowDown" ? 1 : buttons.length - 1)) % buttons.length;
            buttons[next]?.focus();
        }
    }

    return <div ref={root} onBlur={(event) => {
        if (open && (!(event.relatedTarget instanceof Node) || !event.currentTarget.contains(event.relatedTarget))) changeOpen(false);
    }}>
        <button ref={trigger} type="button" className={desktop ? "ghost-btn arc-picker-trigger" : "filter-pill"} data-selected={selected} aria-label={accessibleLabel ?? label} aria-describedby={display === label ? undefined : valueId} aria-haspopup="menu" aria-expanded={open}
            disabled={disabled} title={title ?? (desktop ? display : undefined)} onClick={() => changeOpen(!open)}>{icon}<span id={valueId}>{display}</span>{desktop ? <ChevronDownIcon /> : null}</button>
        {open ? <div ref={menu} tabIndex={-1} className="folder-menu folder-menu-narrow arc-epic-menu" role="menu" aria-label={`${label} choices`}
            data-popover="below-start" style={placed} onKeyDown={onKeyDown}>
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
