import { afterEach, expect, test } from "bun:test";

import type { RegistrySnapshot } from "../../clients/ui/src/layout/model.ts";
import { pageKindId } from "../../clients/ui/src/pagepane/kinds.ts";
import { pageTabs } from "../../clients/ui/src/pagepane/store.ts";
import { currentRoute } from "../../clients/ui/src/pages/routes.ts";
import { initialWorkbenchState, reduceWorkbench, type WorkbenchAction, type WorkbenchState } from "../../clients/ui/src/workbench/state.ts";

const NOTES = pageKindId("/x/notes/notes");
const USAGE = pageKindId("/usage");
const registry: RegistrySnapshot = {
    containers: [NOTES, USAGE].map((id) => ({ id, title: id === NOTES ? "Notes" : "Usage", icon: "page", location: "rightPane" as const })),
    views: [NOTES, USAGE].map((id) => ({ id, title: id, container: id })),
};

afterEach(() => {
    pageTabs.drop(["notes", "usage"]);
});

function apply(state: WorkbenchState, action: WorkbenchAction): WorkbenchState {
    return reduceWorkbench(state, action, registry);
}
function opened(): WorkbenchState {
    let state = apply(initialWorkbenchState(), { type: "layout", action: { type: "openTab", container: USAGE, tab: "usage", area: "center" } });
    state = apply(state, { type: "layout", action: { type: "openTab", container: NOTES, tab: "notes", area: "center" } });
    return state;
}
function visit(state: WorkbenchState, path: string, replace = false, tab = "notes"): WorkbenchState {
    return apply(state, { type: "pageVisit", tab, path, title: "Notes", replace });
}
function paths(state: WorkbenchState): string[] {
    return state.router.history.map((route) => route.kind === "extension" ? route.path : route.kind);
}

test("@core a page visit adds a history entry for its tab and the same place replaces it", () => {
    const start = opened();
    expect(currentRoute(start.router)).toMatchObject({ kind: "extension", path: "/x/notes/notes", tab: "notes" });
    const length = start.router.history.length;
    const home = visit(start, "/x/notes/notes");
    expect(home.router.history).toHaveLength(length);
    const note = visit(home, "/x/notes/notes?note=n1");
    expect(note.router.history).toHaveLength(length + 1);
    expect(currentRoute(note.router)).toEqual({ kind: "extension", path: "/x/notes/notes?note=n1", title: "Notes", tab: "notes" });
    const folder = visit(note, "/x/notes/notes?folder=f1");
    expect(paths(folder).slice(-3)).toEqual(["/x/notes/notes", "/x/notes/notes?note=n1", "/x/notes/notes?folder=f1"]);
});

test("@core a replacing visit updates the entry the page opened as", () => {
    const start = opened();
    const restored = visit(start, "/x/notes/notes?note=n4", true);
    expect(restored.router.history).toHaveLength(start.router.history.length);
    expect(currentRoute(restored.router)).toMatchObject({ path: "/x/notes/notes?note=n4", tab: "notes" });
});

test("visits from a tab that is not the active center tab, or with a foreign path, change nothing", () => {
    const start = opened();
    expect(visit(start, "/usage?x=1", false, "usage")).toBe(start);
    expect(visit(start, "https://evil.test/")).toBe(start);
});

test("@core Back returns to the page tab that recorded the visit", () => {
    let state = visit(opened(), "/x/notes/notes?note=n1");
    pageTabs.visit("notes", "/x/notes/notes?note=n1");
    state = visit(state, "/x/notes/notes?note=n2");
    pageTabs.visit("notes", "/x/notes/notes?note=n2");
    state = apply(state, { type: "layout", action: { type: "activateTab", tab: "usage" } });
    expect(currentRoute(state.router)).toMatchObject({ path: "/usage" });
    state = apply(state, { type: "router", action: { type: "back" } });
    expect(state.layout.panes.center.active).toBe("notes");
    expect(currentRoute(state.router)).toMatchObject({ path: "/x/notes/notes?note=n2", tab: "notes" });
    state = apply(state, { type: "router", action: { type: "back" } });
    expect(state.layout.panes.center.active).toBe("notes");
    expect(currentRoute(state.router)).toMatchObject({ path: "/x/notes/notes?note=n1", tab: "notes" });
    expect(pageTabs.get("notes")).toBeUndefined();
});
