import { useEffect, useRef } from "react";

import { CheckIcon, StarIcon } from "../components/Icons.tsx";
import type { ModelEntry } from "./settings.ts";

export const UNAVAILABLE = "Its provider no longer offers this model";

export interface ModelMenuRowProps {
    readonly entry: ModelEntry;
    readonly sub: string;
    readonly title: string;
    readonly current: boolean;
    readonly focused: boolean;
    // The number key that picks this row, when it has one.
    readonly hint?: number;
    readonly onPick: () => void;
    readonly onPin?: () => void;
}

export function ModelMenuRow({ entry, sub, title, current, focused, hint, onPick, onPin }: ModelMenuRowProps) {
    const ref = useRef<HTMLButtonElement>(null);
    useEffect(() => {
        if (focused) ref.current?.scrollIntoView({ block: "nearest" });
    }, [focused]);

    return (
        <div className="model-row">
            <button
                ref={ref}
                type="button"
                role="menuitemradio"
                aria-checked={current}
                aria-disabled={!entry.available}
                className="menu-item model-item"
                data-focused={focused}
                title={entry.available ? title : UNAVAILABLE}
                onClick={entry.available ? onPick : undefined}
            >
                <span className="model-item-text">
                    <span className="model-item-name">{entry.shortLabel ?? entry.label}</span>
                    {sub === "" ? null : <span className="model-item-sub">{sub}</span>}
                </span>
                {current ? <span className="model-check-slot"><CheckIcon className="menu-check model-check" /></span> : <span className="model-check-slot" />}
                <span className="model-hint">{hint ?? ""}</span>
            </button>
            {onPin === undefined ? null : (
                <button type="button" className="model-star" title="Add to favorites" aria-label={`Add ${entry.shortLabel ?? entry.label} to favorites`} onClick={onPin}>
                    <StarIcon className="model-star-icon" />
                </button>
            )}
        </div>
    );
}
