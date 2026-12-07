import { useEffect, useRef } from "react";

import { CheckIcon, StarFilledIcon, StarIcon } from "../components/Icons.tsx";
import type { ModelEntry } from "./settings.ts";

export const UNAVAILABLE = "Its provider no longer offers this model";

export interface ModelMenuRowProps {
    readonly entry: ModelEntry;
    readonly meta: string;
    readonly title: string;
    readonly current: boolean;
    readonly focused: boolean;
    // The number key that picks this row, when it has one.
    readonly hint?: number;
    readonly favorite: boolean;
    readonly onPick: () => void;
    readonly onPin: (on: boolean) => void;
}

export function ModelMenuRow({ entry, meta, title, current, focused, hint, favorite, onPick, onPin }: ModelMenuRowProps) {
    const ref = useRef<HTMLButtonElement>(null);
    useEffect(() => {
        if (focused) ref.current?.scrollIntoView({ block: "nearest" });
    }, [focused]);
    const name = entry.shortLabel ?? entry.label;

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
                    <span className="model-item-name">{name}</span>
                    {meta === "" ? null : <span className="model-item-meta">{meta}</span>}
                </span>
                {current ? <span className="model-check-slot"><CheckIcon className="menu-check model-check" /></span> : <span className="model-check-slot" />}
                <span className="model-hint">{hint ?? ""}</span>
            </button>
            <button
                type="button"
                className="model-star"
                data-on={favorite ? "true" : undefined}
                title={favorite ? "Remove from favorites" : "Add to favorites"}
                aria-label={`${favorite ? "Remove" : "Add"} ${name} ${favorite ? "from" : "to"} favorites`}
                aria-pressed={favorite}
                onClick={() => onPin(!favorite)}
            >
                {favorite ? <StarFilledIcon className="model-star-icon" /> : <StarIcon className="model-star-icon" />}
            </button>
        </div>
    );
}
