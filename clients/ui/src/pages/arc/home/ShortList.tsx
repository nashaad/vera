import { useState, type ReactNode } from "react";

export const SHORT_LIST_STEP = 20;

export interface ShortListProps<T> {
    readonly items: readonly T[];
    // Keys stay with their row when the list changes, so an open menu keeps its place.
    readonly keyOf: (item: T) => string;
    readonly renderItem: (item: T) => ReactNode;
}

export function ShortList<T>({ items, keyOf, renderItem }: ShortListProps<T>) {
    const [shown, setShown] = useState(SHORT_LIST_STEP);
    const left = items.length - shown;
    return (
        <>
            <ul className="arc-home-list">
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
