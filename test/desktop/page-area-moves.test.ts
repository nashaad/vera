import { expect, test } from "bun:test";
import { defaultLayout, type LayoutState, type RegistrySnapshot } from "../../clients/ui/src/layout/model.ts";
import { currentRoute } from "../../clients/ui/src/pages/routes.ts";
import { initialWorkbenchState, reduceWorkbench } from "../../clients/ui/src/workbench/state.ts";

const path = "/x/vera.notes/notes";
const kind = `page:${path}`;
const registry: RegistrySnapshot = {
    containers: [kind, "core.files"].map((id) => ({ id, title: id, icon: "page", location: "rightPane" as const })),
    views: [kind, "core.files"].map((id) => ({ id, title: id, container: id })),
};

function initial(): ReturnType<typeof initialWorkbenchState> {
    const base = defaultLayout();
    const layout: LayoutState = { ...base, locations: { ...base.locations, rightPane: { ...base.locations.rightPane, visible: true } }, panes: {
        center: { tabs: [{ id: "files", container: "core.files" }], active: "files" },
        rightPane: { tabs: [{ id: "note", container: kind, item: { type: "notes.note", id: "one" } }], active: "note" },
    } };
    return initialWorkbenchState(layout, undefined, registry);
}

test("@core page preference follows menu, body exchange, strip drag and existing item drop", () => {
    for (const source of ["menu", "body", "strip", "item"] as const) {
        let state = initial();
        if (source === "menu") state = reduceWorkbench(state, { type: "layout", action: { type: "moveTabToPane", tab: "note", area: "center" } }, registry);
        if (source === "body") state = reduceWorkbench(state, { type: "moveContent", from: "rightPane", tab: "note", expectedCenter: "files", expectedRoute: currentRoute(state.router) }, registry);
        if (source === "strip") state = reduceWorkbench(state, { type: "openItem", itemType: "pane.tab", id: "note", area: "center", index: 0 }, registry);
        if (source === "item") state = reduceWorkbench(state, { type: "openItem", itemType: "notes.note", id: "one", area: "center", index: 0 }, registry);
        expect(state.layout.pageAreas).toEqual({ [path]: "center" });
        expect(state.layout.panes.center.tabs.some((tab) => tab.id === "note")).toBe(true);
    }
});

test("@core opening, activating and same-pane item placement do not set page preferences", () => {
    let state = initial();
    state = reduceWorkbench(state, { type: "layout", action: { type: "activateTab", tab: "note" } }, registry);
    state = reduceWorkbench(state, { type: "openItem", itemType: "notes.note", id: "one", area: "rightPane", index: 0 }, registry);
    expect(state.layout.pageAreas).toEqual({});
    // The one notes tab takes a second note in place and moves to where it was dropped.
    state = reduceWorkbench(state, { type: "openItem", itemType: "notes.note", id: "two", area: "center" }, registry);
    expect(state.layout.panes.center.tabs.filter((tab) => tab.container === kind)).toHaveLength(1);
    expect(state.layout.panes.rightPane.tabs.filter((tab) => tab.container === kind)).toHaveLength(0);
});
