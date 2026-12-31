import { useCallback, useRef, useState } from "react";

import { ChevronDownIcon, FolderIcon } from "../components/Icons.tsx";
import { usePopoverPlacement } from "../components/usePopoverPlacement.ts";
import { useMenuDismiss } from "./useMenuDismiss.ts";

export interface FolderMenuItem {
    readonly label: string;
    readonly onSelect: () => void;
}

export interface FolderMenuChipProps {
    readonly label: string;
    readonly title?: string | undefined;
    readonly missing?: boolean;
    readonly disabled: boolean;
    readonly items: readonly FolderMenuItem[];
}

// The folder chip of a running session: a button with a menu of folder actions.
export function FolderMenuChip({ label, title, missing = false, disabled, items }: FolderMenuChipProps) {
    const [open, setOpen] = useState(false);
    const root = useRef<HTMLDivElement>(null);
    const close = useCallback(() => setOpen(false), []);
    useMenuDismiss(open, root, close);
    const placed = usePopoverPlacement(open, root);

    return (
        <div className="folder-picker" ref={root}>
            <button
                type="button"
                className="chip chip-button"
                aria-haspopup="menu"
                aria-expanded={open}
                disabled={disabled}
                title={title}
                data-missing={missing ? "true" : undefined}
                onClick={() => setOpen(!open)}
            >
                <FolderIcon className="chip-icon" />
                <span className="chip-label">{label}</span>
                <ChevronDownIcon className="chip-chevron" />
            </button>
            {open ? (
                <div className="folder-menu folder-menu-narrow" role="menu" data-popover="above-start" style={placed}>
                    {items.map((item) => (
                        <button
                            key={item.label}
                            type="button"
                            role="menuitem"
                            className="folder-item"
                            onClick={() => {
                                setOpen(false);
                                item.onSelect();
                            }}
                        >
                            <span className="folder-item-name">{item.label}</span>
                        </button>
                    ))}
                </div>
            ) : null}
        </div>
    );
}
