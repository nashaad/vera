import { beforeEach, expect, test } from "bun:test";

import { defaultLayout, type LayoutState, type RegistrySnapshot } from "../../clients/ui/src/layout/model.ts";
import { forSave } from "../../clients/ui/src/layout/saved.ts";
import { pageKindId } from "../../clients/ui/src/pagepane/kinds.ts";
import { pageTabs } from "../../clients/ui/src/pagepane/store.ts";
import { currentRoute } from "../../clients/ui/src/pages/routes.ts";
import { initialWorkbenchState, libraryShown, reduceWorkbench, type WorkbenchState } from "../../clients/ui/src/workbench/state.ts";
import { NOTES_PAGE_PATH } from "../../extensions/notes/desktop-placement.ts";

const notes = pageKindId(NOTES_PAGE_PATH);
const kinds = ["core.chat", "core.files", notes];
const registry: RegistrySnapshot = {
    containers: kinds.map((id) => ({ id, title: id, icon: id, location: "rightPane" as const })),
    views: kinds.map((id) => ({ id, title: id, container: id })),
};

// A center with `files` shown, a right pane with `notes` (when given), and the panes open or closed as asked.
function start(options: { sidebar?: boolean; rightPane?: boolean; notesIn?: "center" | "rightPane" | "none" } = {}): WorkbenchState {
    const base = defaultLayout();
    const centerFiles = [{ id: "files", container: "core.files" }];
    const notesTabs = options.notesIn === "rightPane" ? [{ id: "notes", container: notes }] : [];
    const layout: LayoutState = {
        ...base,
        locations: {
            ...base.locations,
            sidebar: { ...base.locations.sidebar, visible: options.sidebar ?? true },
            rightPane: { ...base.locations.rightPane, visible: options.rightPane ?? true },
        },
        panes: {
            ...base.panes,
            center: { tabs: centerFiles, active: "files" },
            rightPane: { tabs: notesTabs, active: notesTabs[0]?.id },
        },
    };
    return initialWorkbenchState(layout, undefined, registry);
}

function openNotes(state: WorkbenchState, reg: RegistrySnapshot = registry): WorkbenchState {
    return reduceWorkbench(state, { type: "layout", action: { type: "openWithRoom", container: notes, tab: "notes" } }, reg);
}

function activate(state: WorkbenchState, tab: string, reg: RegistrySnapshot = registry): WorkbenchState {
    return reduceWorkbench(state, { type: "layout", action: { type: "activateTab", tab } }, reg);
}

function setRightPane(state: WorkbenchState, visible: boolean): WorkbenchState {
    return reduceWorkbench(state, { type: "layout", action: { type: "setLocationVisible", location: "rightPane", visible } }, registry);
}

function centerIds(state: WorkbenchState): string[] {
    return state.layout.panes.center.tabs.map((tab) => tab.id);
}

function noteTabCount(state: WorkbenchState): number {
    return [...state.layout.panes.center.tabs, ...state.layout.panes.rightPane.tabs].filter((tab) => tab.container === notes).length;
}

beforeEach(() => {
    pageTabs.reset();
});

test("@core Notes takes the center and only the right pane hides, then it comes back when another tab is shown", () => {
    let state = openNotes(start());
    expect(state.layout.panes.center.active).toBe("notes");
    expect(state.layout.locations.sidebar.visible).toBe(true);
    expect(state.layout.locations.rightPane.visible).toBe(false);
    expect(state.layout.room).toEqual({ tab: "notes" });
    state = activate(state, "files");
    expect(state.layout.locations.sidebar.visible).toBe(true);
    expect(state.layout.locations.rightPane.visible).toBe(true);
    expect(state.layout.room).toBeUndefined();
});

test("@core a sidebar the person hid stays hidden when Notes opens and when it is left", () => {
    let state = openNotes(start({ sidebar: false }));
    expect(state.layout.locations.sidebar.visible).toBe(false);
    state = activate(state, "files");
    expect(state.layout.locations.sidebar.visible).toBe(false);
    expect(state.layout.locations.rightPane.visible).toBe(true);
});

test("@core a right pane that was already closed stays closed after leaving Notes", () => {
    let state = openNotes(start({ rightPane: false }));
    expect(state.layout.room).toBeUndefined();
    state = activate(state, "files");
    expect(state.layout.locations.rightPane.visible).toBe(false);
});

test("@core choosing Notes leaves the Library when Notes is the tab behind it", () => {
    let state = openNotes(start());
    state = reduceWorkbench(state, { type: "router", action: { type: "navigate", route: { kind: "library" } } }, registry);
    expect(libraryShown(state)).toBe(true);
    state = openNotes(state);
    expect(libraryShown(state)).toBe(false);
    expect(currentRoute(state.router)).toMatchObject({ kind: "extension", path: NOTES_PAGE_PATH });
    expect(state.layout.panes.center.active).toBe("notes");
});

test("@core forSave of a state with a room writes the right pane visible and no room", () => {
    const saved = forSave(openNotes(start()).layout, () => false);
    expect(saved.room).toBeUndefined();
    expect(saved.locations.rightPane.visible).toBe(true);
});

test("Notes in the right pane moves to the center without a second Notes tab and the right pane returns only if it was open", () => {
    let state = openNotes(start({ notesIn: "rightPane" }));
    expect(noteTabCount(state)).toBe(1);
    expect(state.layout.panes.center.tabs.map((tab) => tab.container)).toContain(notes);
    expect(state.layout.panes.rightPane.tabs.some((tab) => tab.container === notes)).toBe(false);
    state = activate(state, "files");
    expect(state.layout.locations.rightPane.visible).toBe(true);

    let closed = openNotes(start({ notesIn: "rightPane", rightPane: false }));
    closed = activate(closed, "files");
    expect(closed.layout.locations.rightPane.visible).toBe(false);
});

test("in a project with a full center Notes still lands in the center and the chat tab stays", () => {
    const projectRegistry: RegistrySnapshot = { ...registry, centerTabs: { max: 4, projectMax: 1, inProject: true } };
    const base = defaultLayout();
    const layout: LayoutState = { ...base, panes: { ...base.panes, center: { tabs: [{ id: "chat", container: "core.chat" }], active: "chat" }, rightPane: { tabs: [] } } };
    let state = initialWorkbenchState(layout, undefined, projectRegistry);
    state = openNotes(state, projectRegistry);
    expect(centerIds(state)).toEqual(["chat", "notes"]);
    expect(state.layout.panes.center.active).toBe("notes");
});

test("a full ordinary center with four tabs opens Notes in the center and gives up none of them", () => {
    const fullRegistry: RegistrySnapshot = { ...registry, centerTabs: { max: 4, projectMax: 1, inProject: false } };
    const base = defaultLayout();
    const tabs = ["files", "files1", "files2", "files3"].map((id) => ({ id, container: "core.files" }));
    const layout: LayoutState = { ...base, panes: { ...base.panes, center: { tabs, active: "files" }, rightPane: { tabs: [] } } };
    const state = openNotes(initialWorkbenchState(layout, undefined, fullRegistry), fullRegistry);
    expect(centerIds(state)).toContain("notes");
    expect(state.layout.panes.center.tabs).toHaveLength(5);
});

test("a right pane the person shows in Notes is theirs: hiding it again stays hidden after leaving", () => {
    let state = openNotes(start());
    state = setRightPane(state, true);
    expect(state.layout.room).toBeUndefined();
    expect(activate(state, "files").layout.locations.rightPane.visible).toBe(true);
    state = activate(setRightPane(state, false), "files");
    expect(state.layout.locations.rightPane.visible).toBe(false);
});

test("closing Notes, moving Notes to the right pane and going Back each bring the right pane back", () => {
    let closed = openNotes(start());
    closed = reduceWorkbench(closed, { type: "layout", action: { type: "closeTab", tab: "notes" } }, registry);
    expect(closed.layout.locations.rightPane.visible).toBe(true);

    let moved = openNotes(start());
    moved = reduceWorkbench(moved, { type: "layout", action: { type: "moveTabToPane", tab: "notes", area: "rightPane" } }, registry);
    expect(moved.layout.locations.rightPane.visible).toBe(true);
    expect(moved.layout.room).toBeUndefined();

    let back = reduceWorkbench(start(), { type: "router", action: { type: "navigate", route: { kind: "session", agentId: "crow", title: "crow" } } }, registry);
    back = openNotes(back);
    expect(currentRoute(back.router)).toMatchObject({ kind: "extension", path: NOTES_PAGE_PATH });
    back = reduceWorkbench(back, { type: "router", action: { type: "back" } }, registry);
    expect(back.layout.locations.rightPane.visible).toBe(true);
});

test("clicking Notes again while already in Notes still brings the right pane back on leaving", () => {
    let state = openNotes(openNotes(start()));
    expect(state.layout.room).toEqual({ tab: "notes" });
    state = activate(state, "files");
    expect(state.layout.locations.rightPane.visible).toBe(true);
});

test("clicking Notes after showing the right pane by hand hides it again, and leaving brings it back", () => {
    let state = openNotes(setRightPane(openNotes(start()), true));
    expect(state.layout.locations.rightPane.visible).toBe(false);
    state = activate(state, "files");
    expect(state.layout.locations.rightPane.visible).toBe(true);
});

test("opening a note in Notes keeps the right pane hidden", () => {
    let state = openNotes(start());
    state = reduceWorkbench(state, { type: "openItem", itemType: "notes.note", id: "crow/note", area: "center" }, registry);
    expect(state.layout.panes.center.active).toBe("notes");
    expect(state.layout.locations.rightPane.visible).toBe(false);
    expect(state.layout.room).toEqual({ tab: "notes" });
});
