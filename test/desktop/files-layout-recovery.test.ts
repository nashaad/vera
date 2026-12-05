import { expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { LayoutStore } from "../../clients/desktop/src/layout-store.ts";
import { defaultLayout, type LayoutState, type RegistrySnapshot } from "../../clients/ui/src/layout/model.ts";
import { reduceLayout, type LayoutAction } from "../../clients/ui/src/layout/reducer.ts";
import { findContainer, resolveLayout } from "../../clients/ui/src/layout/resolve.ts";
import { forSave, parseLayout } from "../../clients/ui/src/layout/saved.ts";
import { pageKinds } from "../../clients/ui/src/pagepane/kinds.ts";
import { ContributionRegistry } from "../../clients/ui/src/registry/contributions.ts";
import { CORE_CONTAINERS, registerCoreContributions, registerPaneKind } from "../../clients/ui/src/registry/core.ts";
import { savedFilesSidebarLayout, savedFilesSidebarShape } from "./fixtures/files-sidebar-layout.ts";

function registry(): RegistrySnapshot {
    const contributions = new ContributionRegistry();
    registerCoreContributions(contributions);
    for (const kind of pageKinds([])) registerPaneKind(contributions, kind);
    return contributions.snapshot();
}

function apply(state: LayoutState, action: LayoutAction, snapshot: RegistrySnapshot): LayoutState {
    return reduceLayout(state, action, snapshot);
}

function savedFilesInSidebar(snapshot: RegistrySnapshot): LayoutState {
    let state = apply(defaultLayout(), { type: "moveContainer", container: CORE_CONTAINERS.plan, location: "panel" }, snapshot);
    state = apply(state, { type: "moveContainer", container: CORE_CONTAINERS.files, location: "sidebar" }, snapshot);
    return state;
}

function persisted<T>(state: LayoutState, run: (restored: LayoutState, store: LayoutStore) => T): T {
    const dir = mkdtempSync(join(tmpdir(), "vera-files-layout-"));
    try {
        const store = new LayoutStore(join(dir, "layout.json"));
        expect(store.save(forSave(state, () => false))).toBe(true);
        const restored = store.load();
        expect(restored).toBeDefined();
        return run(restored!, store);
    } finally {
        rmSync(dir, { recursive: true, force: true });
    }
}

function expectFiles(state: LayoutState, snapshot: RegistrySnapshot, location: "sidebar" | "rightPane"): void {
    const layout = resolveLayout(state, snapshot);
    const parent = layout.locations[location].containers.find((container) => container.views.some((view) => view.id === CORE_CONTAINERS.files));
    expect(parent).toBeDefined();
    expect(findContainer(layout, CORE_CONTAINERS.plan)?.location).toBe("panel");
    if (location === "rightPane") {
        expect(layout.locations.rightPane.visible).toBe(true);
        expect(layout.locations.rightPane.activeTab?.container.id).toBe(parent!.id);
    }
}

test("@core recorded Files sidebar layout round trips and preserves unrelated placements on recovery", () => {
    const snapshot = registry();
    const dir = mkdtempSync(join(tmpdir(), "vera-files-layout-"));
    try {
        const path = join(dir, "layout.json");
        writeFileSync(path, JSON.stringify(savedFilesSidebarShape));
        const store = new LayoutStore(path);
        const restored = store.load()!;
        expect(restored).toBeDefined();
        const before = resolveLayout(restored, snapshot);
        expect(before.locations.sidebar.active?.id).toBe(CORE_CONTAINERS.files);
        expect(before.locations.rightPane.visible).toBe(false);
        expect(restored.panes.rightPane.tabs).toEqual([]);
        expect(restored.containerLocation["generated.page:/usage.2"]).toBe("rightPane");
        expect(restored.viewContainer["page:/usage"]).toBe("generated.page:/usage.2");
        expect(restored.generated["generated.page:/usage.2"]).toEqual({ title: "Usage", icon: "page" });
        for (const action of [
            { type: "resetView", view: CORE_CONTAINERS.files },
            { type: "resetContainer", container: CORE_CONTAINERS.files },
            { type: "moveContainer", container: CORE_CONTAINERS.files, location: "rightPane" },
        ] satisfies LayoutAction[]) {
            const moved = apply(restored, action, snapshot);
            const right = resolveLayout(moved, snapshot).locations.rightPane;
            expect(right.visible).toBe(true);
            expect(right.activeTab?.container.id).toBe(CORE_CONTAINERS.files);
            expect(right.tabs.map((tab) => tab.container.id)).toEqual([CORE_CONTAINERS.files]);
            expect(moved.containerLocation["page:/usage"]).toBe("sidebar");
            expect(moved.containerLocation["generated.page:/usage.2"]).toBe("rightPane");
            expect(moved.viewContainer).toEqual(restored.viewContainer);
            expect(moved.viewOrder).toEqual(restored.viewOrder);
            expect(moved.hiddenViews).toEqual(restored.hiddenViews);
            expect(moved.collapsedViews).toEqual(restored.collapsedViews);
            const after = resolveLayout(moved, snapshot);
            for (const location of ["sidebar", "rightPane", "panel"] as const) {
                expect(after.locations[location].containers.map((container) => container.id).filter((id) => id !== CORE_CONTAINERS.files))
                    .toEqual(before.locations[location].containers.map((container) => container.id).filter((id) => id !== CORE_CONTAINERS.files));
            }
            expect(moved.locations.sidebar.size).toBe(543);
            expect(moved.locations.rightPane.size).toBe(434);
            expect(moved.locations.panel).toEqual(restored.locations.panel);
            expect(store.save(forSave(moved, () => false))).toBe(true);
            const reloaded = store.load()!;
            expect(resolveLayout(reloaded, snapshot).locations.rightPane.activeTab?.container.id).toBe(CORE_CONTAINERS.files);
            const back = apply(reloaded, { type: "moveContainer", container: CORE_CONTAINERS.files, location: "sidebar" }, snapshot);
            expect(resolveLayout(back, snapshot).locations.sidebar.active?.id).toBe(CORE_CONTAINERS.files);
        }
    } finally {
        rmSync(dir, { recursive: true, force: true });
    }
});

test("@core generated saved location preserves explicit overrides and ignores invalid locations", () => {
    const state = savedFilesSidebarLayout();
    const id = "generated.page:/usage.2";
    const { [id]: _legacy, ...otherLocations } = state.containerLocation;
    const generated = { ...state.generated, [id]: { ...state.generated[id]!, location: "rightPane" } };
    const migrated = parseLayout({ ...state, generated, containerLocation: otherLocations });
    expect(migrated?.containerLocation[id]).toBe("rightPane");
    const explicit = parseLayout({ ...state, generated, containerLocation: { ...otherLocations, [id]: "panel" } });
    expect(explicit?.containerLocation[id]).toBe("panel");
    const invalid = parseLayout({ ...state, generated: { ...generated, [id]: { ...generated[id], location: "invalid" } }, containerLocation: otherLocations });
    expect(invalid?.containerLocation[id]).toBeUndefined();
    const chat = parseLayout({
        ...state,
        generated: { ...generated, [CORE_CONTAINERS.chat]: { title: "Chat", icon: "chat", location: "sidebar" } },
        containerLocation: otherLocations,
    });
    expect(chat?.containerLocation[CORE_CONTAINERS.chat]).toBeUndefined();
});

test("@core saved Files container in the sidebar returns to the right pane on view reset", () => {
    const snapshot = registry();
    persisted(savedFilesInSidebar(snapshot), (restored, store) => {
        expectFiles(restored, snapshot, "sidebar");
        const reset = apply(restored, { type: "resetView", view: CORE_CONTAINERS.files }, snapshot);
        expectFiles(reset, snapshot, "rightPane");
        expect(store.save(forSave(reset, () => false))).toBe(true);
        expectFiles(store.load()!, snapshot, "rightPane");
    });
});

test("@core saved Files container can reset or move and return to the sidebar", () => {
    const snapshot = registry();
    persisted(savedFilesInSidebar(snapshot), (restored) => {
        expectFiles(restored, snapshot, "sidebar");
        for (const action of [
            { type: "resetContainer", container: CORE_CONTAINERS.files },
            { type: "moveContainer", container: CORE_CONTAINERS.files, location: "rightPane" },
        ] satisfies LayoutAction[]) {
            const right = apply(restored, action, snapshot);
            expectFiles(right, snapshot, "rightPane");
            const sidebar = apply(right, { type: "moveContainer", container: CORE_CONTAINERS.files, location: "sidebar" }, snapshot);
            expectFiles(sidebar, snapshot, "sidebar");
        }
    });
});

test("@core saved generated Files container resets home even when its registered container was moved", () => {
    const snapshot = registry();
    const moved = apply(savedFilesInSidebar(snapshot), { type: "moveView", view: CORE_CONTAINERS.files, to: { location: "sidebar" } }, snapshot);
    const generated = Object.keys(moved.generated)[0]!;
    expect(generated).toBeDefined();
    persisted(moved, (restored) => {
        expectFiles(restored, snapshot, "sidebar");
        const reset = apply(restored, { type: "resetContainer", container: generated }, snapshot);
        expectFiles(reset, snapshot, "rightPane");
        expect(reset.generated[generated]).toBeUndefined();
    });
});
