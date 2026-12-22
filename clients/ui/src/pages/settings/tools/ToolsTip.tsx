import { useId, useRef, useState, type KeyboardEvent } from "react";

import { InfoIcon } from "../../../components/Icons.tsx";
import { usePopoverPlacement } from "../../../components/usePopoverPlacement.ts";

export const CACHE_TIP_TEXT = "Open sessions keep the tools they started with, so their prompt cache stays valid. When an older session is resumed with a different tool list, its first request rebuilds the cache once.";
export const ON_DEMAND_TIP_HEADING = "On demand";
export const ON_DEMAND_TIP_TEXT = "Experimental. Works best with large MCP servers. Some models have trouble running tools this way.";

// The panel is position: fixed, so the settings scroll container cannot clip it.
export function ToolsTip() {
    const [open, setOpen] = useState(false);
    const root = useRef<HTMLSpanElement>(null);
    const id = useId();
    const placed = usePopoverPlacement(open, root);

    const onMouseLeave = (): void => {
        const focused = root.current?.contains(document.activeElement) ?? false;
        if (!focused) setOpen(false);
    };

    const onKeyDown = (event: KeyboardEvent<HTMLButtonElement>): void => {
        if (event.key !== "Escape" || !open) return;
        // Stops the Escape here, so it closes only this tip and not the Settings page.
        event.stopPropagation();
        setOpen(false);
    };

    return (
        <span className="tools-tip-anchor" ref={root} onMouseEnter={() => setOpen(true)} onMouseLeave={onMouseLeave}>
            <button
                type="button"
                className="tools-tip-button"
                aria-label="About these settings"
                aria-describedby={open ? id : undefined}
                onFocus={() => setOpen(true)}
                onBlur={() => setOpen(false)}
                onClick={() => setOpen(true)}
                onKeyDown={onKeyDown}
            >
                <InfoIcon />
            </button>
            {open ? (
                <span role="tooltip" id={id} data-popover="below-start" className="tools-tip" style={placed}>
                    <span className="tools-tip-paragraph">{CACHE_TIP_TEXT}</span>
                    <span className="tools-tip-heading">{ON_DEMAND_TIP_HEADING}</span>
                    <span className="tools-tip-paragraph">{ON_DEMAND_TIP_TEXT}</span>
                </span>
            ) : null}
        </span>
    );
}
