import type { KeyboardEvent } from "react";

import type { PluginsTab } from "./sections.ts";

const TABS: readonly { readonly id: PluginsTab; readonly label: string }[] = [
    { id: "plugins", label: "Plugins" },
    { id: "skills", label: "Skills" },
];

export function PageTabs({ tab, onPick }: { readonly tab: PluginsTab; readonly onPick: (tab: PluginsTab) => void }) {
    const onKeyDown = (event: KeyboardEvent<HTMLDivElement>): void => {
        if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
        event.preventDefault();
        const other = TABS.find((candidate) => candidate.id !== tab)!.id;
        onPick(other);
        event.currentTarget.querySelector<HTMLElement>(`[data-tab="${other}"]`)?.focus();
    };
    return (
        <div className="plugins-tabs" role="tablist" aria-label="Plugins and skills" onKeyDown={onKeyDown}>
            {TABS.map((candidate) => (
                <button
                    key={candidate.id}
                    type="button"
                    role="tab"
                    aria-selected={tab === candidate.id}
                    tabIndex={tab === candidate.id ? 0 : -1}
                    data-tab={candidate.id}
                    onClick={() => onPick(candidate.id)}
                >
                    {candidate.label}
                </button>
            ))}
        </div>
    );
}
