import { useLayoutEffect, useRef, useState, type ReactNode } from "react";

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
    const list = useRef<HTMLUListElement>(null);
    const firstRevealed = useRef<number | null>(null);

    // The last "Show N more" goes away when pressed, so the first row it revealed takes the focus.
    useLayoutEffect(() => {
        const index = firstRevealed.current;
        firstRevealed.current = null;
        if (index === null || left > 0) return;
        list.current?.children[index]?.querySelector<HTMLElement>("button")?.focus();
    }, [shown]);

    const showMore = () => {
        firstRevealed.current = shown;
        setShown(shown + SHORT_LIST_STEP);
    };
    const className = listClassName === undefined ? "arc-home-list" : `arc-home-list ${listClassName}`;
    return (
        <>
            <ul className={className} ref={list}>
                {items.slice(0, shown).map((item) => <li key={keyOf(item)}>{renderItem(item)}</li>)}
            </ul>
            {left > 0 && (
                <button type="button" className="arc-home-more" onClick={showMore}>
                    {`Show ${Math.min(SHORT_LIST_STEP, left)} more`}
                </button>
            )}
        </>
    );
}
