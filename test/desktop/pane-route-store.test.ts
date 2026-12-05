import { expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { LayoutStore } from "../../clients/desktop/src/layout-store.ts";
import { defaultLayout } from "../../clients/ui/src/layout/model.ts";
import { forSave } from "../../clients/ui/src/layout/saved.ts";
import { ROUTE_PANE_KIND, SETTINGS_PANE_KIND } from "../../clients/ui/src/pages/pane-route.ts";

test("built-in routes persist in both panes through the layout store", () => {
    const dir = mkdtempSync(join(tmpdir(), "vera-pane-route-"));
    try {
        const store = new LayoutStore(join(dir, "layout.json"));
        const state = { ...defaultLayout(), panes: {
            center: { active: "tab.1", tabs: [
                { id: "tab.1", container: SETTINGS_PANE_KIND, route: { kind: "settings" as const } },
                { id: "tab.2", container: ROUTE_PANE_KIND, route: { kind: "arcTask" as const, taskId: "mbp-82" } },
            ] },
            rightPane: { active: "tab.3", tabs: [
                { id: "tab.3", container: ROUTE_PANE_KIND, route: { kind: "workspace" as const, folder: "/crow" } },
                { id: "tab.4", container: ROUTE_PANE_KIND, route: { kind: "arcTasks" as const, scope: { project: 1, projectName: "Crow", epic: 2, epicName: "Nest" }, recent: true, savedFilterId: 3, showSaved: false, criteria: { status: "ready" as const, project: 1, includeArchived: false, cursor: null } } },
            ] },
        } };
        expect(store.save(forSave(state, () => false))).toBe(true);
        expect(store.load()?.panes).toEqual(state.panes);
    } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("invalid routes and settings placements are discarded without losing valid tabs", () => {
    const dir = mkdtempSync(join(tmpdir(), "vera-pane-route-"));
    try {
        const store = new LayoutStore(join(dir, "layout.json"));
        const tab = (id: string, container: string, route: unknown) => ({ id, container, route });
        const state = { ...defaultLayout(), panes: {
            center: { tabs: [tab("a", ROUTE_PANE_KIND, { kind: "arcTasks", criteria: { overdue: "yes" } }), tab("b", ROUTE_PANE_KIND, { kind: "home", folder: 2 }), tab("c", SETTINGS_PANE_KIND, { kind: "settings" })] },
            rightPane: { tabs: [tab("d", SETTINGS_PANE_KIND, { kind: "settings" }), tab("e", ROUTE_PANE_KIND, { kind: "settings" }), tab("f", ROUTE_PANE_KIND, { kind: "arcTask", taskId: "mbp-1" }), tab("g", ROUTE_PANE_KIND, { kind: "arcTasks", criteria: { q: "x".repeat(40000) } })] },
        } };
        expect(store.save(state)).toBe(true);
        expect(store.load()?.panes.center.tabs.map((item) => item.id)).toEqual(["c"]);
        expect(store.load()?.panes.rightPane.tabs.map((item) => item.id)).toEqual(["f"]);
    } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("v1 layout migration still restores center and right tabs", () => {
    const dir = mkdtempSync(join(tmpdir(), "vera-pane-route-"));
    try {
        const path = join(dir, "layout.json");
        writeFileSync(path, JSON.stringify({ version: 1, center: { id: "tab.1", container: "ext.notes" }, tabs: [{ id: "tab.2", container: "core.files" }], locations: { rightPane: { active: "tab.2" } } }));
        const restored = new LayoutStore(path).load();
        expect(restored?.panes.center.tabs).toEqual([{ id: "tab.1", container: "ext.notes" }]);
        expect(restored?.panes.rightPane).toEqual({ tabs: [{ id: "tab.2", container: "core.files" }], active: "tab.2" });
    } finally { rmSync(dir, { recursive: true, force: true }); }
});
