import { expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { LayoutStore } from "../../clients/desktop/src/layout-store.ts";
import { defaultLayout, type LayoutState, type RegistrySnapshot } from "../../clients/ui/src/layout/model.ts";
import { reduceLayout, type LayoutAction } from "../../clients/ui/src/layout/reducer.ts";
import { findContainer, resolveLayout } from "../../clients/ui/src/layout/resolve.ts";
import { forSave } from "../../clients/ui/src/layout/saved.ts";
import { ContributionRegistry } from "../../clients/ui/src/registry/contributions.ts";
import { CORE_CONTAINERS, CORE_VIEWS, registerCoreContributions } from "../../clients/ui/src/registry/core.ts";

function registry(): RegistrySnapshot {
    const contributions = new ContributionRegistry();
    registerCoreContributions(contributions);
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

function persisted(state: LayoutState, run: (restored: LayoutState, store: LayoutStore) => void): void {
    const dir = mkdtempSync(join(tmpdir(), "vera-layout-view-reset-"));
    try {
        const store = new LayoutStore(join(dir, "layout.json"));
        expect(store.save(forSave(state, () => false))).toBe(true);
        const restored = store.load();
        expect(restored).toBeDefined();
        run(restored!, store);
    } finally {
        rmSync(dir, { recursive: true, force: true });
    }
}

function expectFiles(state: LayoutState, snapshot: RegistrySnapshot, location: "sidebar" | "rightPane"): void {
    const layout = resolveLayout(state, snapshot);
    const parent = layout.locations[location].containers.find((container) => container.views.some((view) => view.id === CORE_VIEWS.files));
    expect(parent).toBeDefined();
    expect(findContainer(layout, CORE_CONTAINERS.plan)?.location).toBe("panel");
    if (location === "rightPane") {
        expect(parent!.id).toBe(CORE_CONTAINERS.files);
        expect(layout.locations.rightPane.visible).toBe(true);
        expect(layout.locations.rightPane.activeTab?.container.id).toBe(CORE_CONTAINERS.files);
    }
}

test("@core saved Files in the sidebar returns home on view reset and survives reload", () => {
    const snapshot = registry();
    persisted(savedFilesInSidebar(snapshot), (restored, store) => {
        expectFiles(restored, snapshot, "sidebar");
        const reset = apply(restored, { type: "resetView", view: CORE_VIEWS.files }, snapshot);
        expectFiles(reset, snapshot, "rightPane");
        expect(store.save(forSave(reset, () => false))).toBe(true);
        const reloaded = store.load();
        expect(reloaded).toBeDefined();
        expectFiles(reloaded!, snapshot, "rightPane");
    });
});

test("@core saved Files can reset or move home and return to the sidebar", () => {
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

test("@core resetting a generated Files container also returns its moved home container", () => {
    const snapshot = registry();
    const moved = apply(savedFilesInSidebar(snapshot), { type: "moveView", view: CORE_VIEWS.files, to: { location: "sidebar" } }, snapshot);
    const generated = Object.keys(moved.generated)[0];
    expect(generated).toBeDefined();
    expect(moved.containerLocation[CORE_CONTAINERS.files]).toBe("sidebar");
    persisted(moved, (restored) => {
        expectFiles(restored, snapshot, "sidebar");
        const reset = apply(restored, { type: "resetContainer", container: generated! }, snapshot);
        expectFiles(reset, snapshot, "rightPane");
        expect(reset.generated[generated!]).toBeUndefined();
    });
});
