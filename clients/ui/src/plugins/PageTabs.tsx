import type { PluginsTab } from "./sections.ts";
import { TabList } from "./TabList.tsx";

const TABS: readonly { readonly id: PluginsTab; readonly label: string }[] = [
    { id: "plugins", label: "Plugins" },
    { id: "skills", label: "Skills" },
];

export function PageTabs({ tab, onPick }: { readonly tab: PluginsTab; readonly onPick: (tab: PluginsTab) => void }) {
    return (
        <TabList tabs={TABS} selected={tab} onPick={onPick} label="Plugins and skills" className="plugins-tabs" idAttribute="data-tab" />
    );
}
