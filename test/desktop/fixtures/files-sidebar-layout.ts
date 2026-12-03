import type { LayoutState } from "../../../clients/ui/src/layout/model.ts";
import { parseLayout } from "../../../clients/ui/src/layout/saved.ts";

export const savedFilesSidebarShape = {
    version: 1,
    locations: {
        sidebar: { visible: true, size: 543, active: "core.files" },
        rightPane: { visible: false, size: 434 },
        panel: { visible: true, size: 405 },
    },
    containerLocation: { "page:/usage": "sidebar", "generated.page:/usage.2": "rightPane", "core.files": "sidebar" },
    containerOrder: {
        sidebar: ["core.sessions", "page:/usage", "core.files"],
        rightPane: ["core.changes", "core.browser", "core.subagents", "page:/runs", "page:/x/vera.artifacts/artifacts", "page.generic", "generated.page:/usage.2"],
        panel: [],
    },
    viewContainer: { "page:/usage": "generated.page:/usage.2" },
    viewOrder: { "generated.page:/usage.2": ["page:/usage"] },
    hiddenContainers: [],
    tabs: [],
    recentTabs: [],
    tabSeq: 20,
    hiddenViews: [],
    collapsedViews: [],
    generated: { "generated.page:/usage.2": { title: "Usage", icon: "page" } },
};

export function savedFilesSidebarLayout(): LayoutState {
    const state = parseLayout(savedFilesSidebarShape);
    if (state === undefined) throw new Error("Saved Files layout is invalid");
    return state;
}
