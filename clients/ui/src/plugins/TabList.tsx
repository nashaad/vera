import type { KeyboardEvent } from "react";

export interface TabListProps<Id extends string> {
    readonly tabs: readonly { readonly id: Id; readonly label: string }[];
    readonly selected: Id;
    readonly onPick: (tab: Id) => void;
    readonly label: string;
    readonly className: string;
    readonly tabClassName?: string;
    // The attribute that carries each tab's id.
    readonly idAttribute: "data-tab" | "data-plugin-tab";
}

// One tab is in the Tab order; Left and Right move between them.
export function TabList<Id extends string>({ tabs, selected, onPick, label, className, tabClassName, idAttribute }: TabListProps<Id>) {
    const onKeyDown = (event: KeyboardEvent<HTMLDivElement>): void => {
        const step = event.key === "ArrowRight" ? 1 : event.key === "ArrowLeft" ? -1 : 0;
        if (step === 0) return;
        event.preventDefault();
        const at = tabs.findIndex((tab) => tab.id === selected);
        const next = tabs[(at + step + tabs.length) % tabs.length]!.id;
        onPick(next);
        event.currentTarget.querySelector<HTMLElement>(`[${idAttribute}="${next}"]`)?.focus();
    };
    return (
        <div className={className} role="tablist" aria-label={label} onKeyDown={onKeyDown}>
            {tabs.map((tab) => (
                <button
                    key={tab.id}
                    type="button"
                    role="tab"
                    aria-selected={selected === tab.id}
                    tabIndex={selected === tab.id ? 0 : -1}
                    className={tabClassName}
                    onClick={() => onPick(tab.id)}
                    {...{ [idAttribute]: tab.id }}
                >
                    {tab.label}
                </button>
            ))}
        </div>
    );
}
