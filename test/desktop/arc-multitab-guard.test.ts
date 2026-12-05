import { expect, test } from "bun:test";
import { defaultLayout } from "../../clients/ui/src/layout/model.ts";
import { INITIAL_ROUTER } from "../../clients/ui/src/pages/routes.ts";
import { registerArcDraft, discardArcDraft } from "../../clients/ui/src/pages/arc/draft-guard.ts";
import { removedDirtyArcTabs } from "../../clients/ui/src/pages/arc/guard-navigation.ts";
import { reduceWorkbench, type WorkbenchState } from "../../clients/ui/src/workbench/state.ts";
import { ROUTE_PANE_KIND } from "../../clients/ui/src/pages/pane-route.ts";
import type { RegistrySnapshot } from "../../clients/ui/src/layout/model.ts";

test("moving and closing separate dirty task tabs guards only the removed draft", () => {
    const layout = defaultLayout();
    const tabs = [
        { id: "one", container: ROUTE_PANE_KIND, route: { kind: "arcTask" as const, taskId: "one" } },
        { id: "two", container: ROUTE_PANE_KIND, route: { kind: "arcTask" as const, taskId: "two" } },
    ];
    const registry: RegistrySnapshot = { containers: [{ id: ROUTE_PANE_KIND, title: "Tasks", icon: "tasks", location: "rightPane" }], views: [] };
    const current: WorkbenchState = { layout: { ...layout, panes: { ...layout.panes, center: { tabs, active: "one" } } }, router: INITIAL_ROUTER };
    let one = true;
    let two = true;
    const releaseOne = registerArcDraft({ tab: "one", isDirty: () => one, isSaving: () => false, discard: () => { one = false; } });
    const releaseTwo = registerArcDraft({ tab: "two", isDirty: () => two, isSaving: () => false, discard: () => { two = false; } });
    try {
        const moved = reduceWorkbench(current, { type: "openItem", itemType: "pane.tab", id: "one", area: "rightPane" }, registry);
        expect(moved.layout.panes.rightPane.tabs.some((tab) => tab.id === "one")).toBe(true);
        expect(removedDirtyArcTabs(current, moved).size).toBe(0);
        const closed = reduceWorkbench(moved, { type: "layout", action: { type: "closeTab", tab: "one" } }, registry);
        const removed = removedDirtyArcTabs(moved, closed);
        expect([...removed]).toEqual(["one"]);
        expect(discardArcDraft(removed)).toBe(true);
        expect(one).toBe(false);
        expect(two).toBe(true);
    } finally {
        releaseOne();
        releaseTwo();
    }
});

test("a task editor is guarded regardless of its containing tab kind", () => {
    const layout = defaultLayout();
    const tab = { id: "arc-list", container: "route", route: { kind: "arcTasks" as const } };
    const current: WorkbenchState = { layout: { ...layout, panes: { ...layout.panes, center: { ...layout.panes.center, tabs: [tab], active: tab.id } } }, router: INITIAL_ROUTER };
    const removed = { ...current, layout: { ...current.layout, panes: { ...current.layout.panes, center: { ...current.layout.panes.center, tabs: [], active: undefined } } } };
    const release = registerArcDraft({ tab: tab.id, isDirty: () => true, isSaving: () => false, discard: () => {} });
    try {
        expect([...removedDirtyArcTabs(current, removed)]).toEqual([tab.id]);
    } finally {
        release();
    }
});

test("dirty draft removal is scoped to the removed tab", () => {
    const layout = defaultLayout();
    const tabs = [
        { id: "one", container: "route", route: { kind: "arcTask" as const, taskId: "one" } },
        { id: "two", container: "route", route: { kind: "arcTask" as const, taskId: "two" } },
    ];
    const current: WorkbenchState = { layout: { ...layout, panes: { ...layout.panes, center: { ...layout.panes.center, tabs, active: "one" } } }, router: INITIAL_ROUTER };
    let one = true;
    let two = true;
    const releaseOne = registerArcDraft({ tab: "one", isDirty: () => one, isSaving: () => false, discard: () => { one = false; } });
    const releaseTwo = registerArcDraft({ tab: "two", isDirty: () => two, isSaving: () => true, discard: () => { two = false; } });
    try {
        const switched = { ...current, layout: { ...current.layout, panes: { ...current.layout.panes, center: { ...current.layout.panes.center, active: "two" } } } };
        expect(removedDirtyArcTabs(current, switched).size).toBe(0);
        const removed = { ...switched, layout: { ...switched.layout, panes: { ...switched.layout.panes, center: { ...switched.layout.panes.center, tabs: [tabs[1]!] } } } };
        const affected = removedDirtyArcTabs(current, removed);
        expect([...affected]).toEqual(["one"]);
        expect(discardArcDraft(affected)).toBe(true);
        expect(one).toBe(false);
        expect(two).toBe(true);
    } finally {
        releaseOne();
        releaseTwo();
    }
});
