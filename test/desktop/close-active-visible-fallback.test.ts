import { expect, test } from "bun:test";
import { defaultLayout, type ContentAreaId, type RegistrySnapshot } from "../../clients/ui/src/layout/model.ts";
import { reduceLayout } from "../../clients/ui/src/layout/reducer.ts";
import { resolveLayout } from "../../clients/ui/src/layout/resolve.ts";
import { registerArcDraft, discardArcDraft } from "../../clients/ui/src/pages/arc/draft-guard.ts";
import { removedDirtyArcTabs } from "../../clients/ui/src/pages/arc/guard-navigation.ts";
import { INITIAL_ROUTER } from "../../clients/ui/src/pages/routes.ts";
import { reduceWorkbench, type WorkbenchState } from "../../clients/ui/src/workbench/state.ts";

const registry: RegistrySnapshot = {
    containers: [
        { id: "crow", title: "Crow", icon: "bird", location: "rightPane" },
        { id: "map", title: "Map", icon: "map", location: "rightPane" },
    ],
    views: [
        { id: "crow.view", title: "Crow", container: "crow" },
        { id: "map.view", title: "Map", container: "map" },
    ],
};

for (const area of ["center", "rightPane"] as const) {
    for (const cause of ["hidden view", "unavailable contribution"] as const) {
        test(`close active uses visible fallback in ${area} with ${cause}`, () => {
            let layout = reduceLayout(defaultLayout(), { type: "openTab", area, container: "crow", tab: "a" }, registry);
            layout = reduceLayout(layout, { type: "openTab", area, container: "map", tab: "b" }, registry);
            layout = reduceLayout(layout, { type: "activateTab", tab: "a" }, registry);
            const currentRegistry = cause === "unavailable contribution"
                ? { containers: registry.containers.filter((entry) => entry.id !== "crow"), views: registry.views.filter((entry) => entry.id !== "crow.view") }
                : registry;
            if (cause === "hidden view") layout = reduceLayout(layout, { type: "setViewHidden", view: "crow.view", hidden: true }, registry);
            const current: WorkbenchState = { layout, router: INITIAL_ROUTER };
            expect(resolveLayout(layout, currentRegistry).panes[area].activeTab?.id).toBe("b");
            let dirtyA = true;
            let dirtyB = true;
            const releaseA = registerArcDraft({ tab: "a", isDirty: () => dirtyA, isSaving: () => false, discard: () => { dirtyA = false; } });
            const releaseB = registerArcDraft({ tab: "b", isDirty: () => dirtyB, isSaving: () => false, discard: () => { dirtyB = false; } });
            try {
                const next = reduceWorkbench(current, { type: "layout", action: { type: "closeActiveTab", area } }, currentRegistry);
                expect(reduceWorkbench(current, { type: "layout", action: { type: "closeActiveTab" } }, currentRegistry)).toEqual(next);
                expect(next.layout.panes[area].tabs.map((tab) => tab.id)).toEqual(["a"]);
                expect(next.layout.panes[area].active).toBe("a");
                expect(next.layout.recentTabs).toEqual(["a"]);
                const removed = removedDirtyArcTabs(current, next);
                expect([...removed]).toEqual(["b"]);
                expect(discardArcDraft(removed)).toBe(true);
                expect(dirtyA).toBe(true);
                expect(dirtyB).toBe(false);
                expect(removedDirtyArcTabs(current, next).size).toBe(0);
                const restored = cause === "hidden view"
                    ? { ...next.layout, hiddenViews: [] }
                    : next.layout;
                expect(resolveLayout(restored, registry).panes[area].activeTab?.id).toBe("a");
            } finally {
                releaseA();
                releaseB();
            }
        });
    }
}

test("close active ignores an invisible right pane and panes without visible tabs", () => {
    for (const area of ["center", "rightPane"] as readonly ContentAreaId[]) {
        let layout = reduceLayout(defaultLayout(), { type: "openTab", area, container: "crow", tab: "a" }, registry);
        if (area === "rightPane") {
            const hiddenPane = reduceLayout(layout, { type: "setLocationVisible", location: "rightPane", visible: false }, registry);
            expect(reduceLayout(hiddenPane, { type: "closeActiveTab" }, registry)).toBe(hiddenPane);
            expect(reduceLayout(hiddenPane, { type: "closeActiveTab", area }, registry)).toBe(hiddenPane);
        }
        const missing = { containers: [], views: [] };
        expect(reduceLayout(layout, { type: "closeActiveTab", area }, missing)).toBe(layout);
        expect(reduceLayout(layout, { type: "closeActiveTab" }, missing)).toBe(layout);
        layout = reduceLayout(layout, { type: "setViewHidden", view: "crow.view", hidden: true }, registry);
        expect(resolveLayout(layout, registry).panes[area].activeTab).toBeUndefined();
        expect(reduceLayout(layout, { type: "closeActiveTab", area }, registry)).toBe(layout);
    }
});
