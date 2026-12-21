import { useState, type ReactNode } from "react";

export const SHORT_LIST_STEP = 20;

export interface ShortListProps<T> {
    readonly items: readonly T[];
    // Keys stay with their row when the list changes, so an open menu keeps its place.
    readonly keyOf: (item: T) => string;
    readonly renderItem: (item: T) => ReactNode;
    // Added to the list beside the shared list class, for layouts such as a grid.
    readonly listClassName?: string;
    // How many rows show before the first "Show N more". Later presses add SHORT_LIST_STEP each.
    readonly first?: number;
}

export function ShortList<T>({ items, keyOf, renderItem, listClassName, first = SHORT_LIST_STEP }: ShortListProps<T>) {
    const [shown, setShown] = useState(first);
    const left = items.length - shown;
    const className = listClassName === undefined ? "arc-home-list" : `arc-home-list ${listClassName}`;
    return (
        <>
            <ul className={className}>
                {items.slice(0, shown).map((item) => <li key={keyOf(item)}>{renderItem(item)}</li>)}
            </ul>
            {left > 0 && (
                <button type="button" className="arc-home-more" onClick={() => setShown(shown + SHORT_LIST_STEP)}>
                    {`Show ${Math.min(SHORT_LIST_STEP, left)} more`}
                </button>
            )}
        </>
    );
}
