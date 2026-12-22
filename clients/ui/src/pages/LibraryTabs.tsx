import { pageKey, tabPage, type LibraryTab } from "../pagepane/library-cards.ts";
import type { ServedPage } from "../protocol/bridge.ts";

export interface LibraryTabsProps {
    readonly pages: readonly ServedPage[];
    readonly activeTab: LibraryTab;
    readonly showStarred: boolean;
    readonly onChoose: (tab: LibraryTab) => void;
}

// Recents, then Starred when a page declares star, then one tab per Library page.
export function LibraryTabs({ pages, activeTab, showStarred, onChoose }: LibraryTabsProps) {
    const activeKey = tabPage(activeTab);
    return (
        <div className="library-tabs" role="tablist" data-library-tabs>
            <TabButton name="recents" label="Recents" selected={activeTab === "recents"} onSelect={() => onChoose("recents")} />
            {showStarred ? <TabButton name="starred" label="Starred" selected={activeTab === "starred"} onSelect={() => onChoose("starred")} /> : null}
            {pages.map((page) => (
                <TabButton key={page.path} name={pageKey(page)} label={page.label} selected={activeKey === pageKey(page)} onSelect={() => onChoose({ page: pageKey(page) })} />
            ))}
        </div>
    );
}

function TabButton({ name, label, selected, onSelect }: { readonly name: string; readonly label: string; readonly selected: boolean; readonly onSelect: () => void }) {
    return (
        <button type="button" role="tab" className="library-tab" data-library-tab={name} aria-selected={selected} onClick={onSelect}>{label}</button>
    );
}
