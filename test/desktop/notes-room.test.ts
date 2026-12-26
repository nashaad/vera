import { beforeEach, expect, test } from "bun:test";

import { defaultLayout, type LayoutState, type RegistrySnapshot } from "../../clients/ui/src/layout/model.ts";
import { forSave } from "../../clients/ui/src/layout/saved.ts";
import { pageKindId } from "../../clients/ui/src/pagepane/kinds.ts";
import { pageTabs } from "../../clients/ui/src/pagepane/store.ts";
import { currentRoute } from "../../clients/ui/src/pages/routes.ts";
import { pageTabFor } from "../../clients/ui/src/pagepane/open.ts";
import { isNoteOpen, isUnsavedNotePlace, notesRoomAfterStep } from "../../clients/ui/src/workbench/notes-open.ts";
import { initialWorkbenchState, reduceWorkbench, type WorkbenchAction, type WorkbenchState } from "../../clients/ui/src/workbench/state.ts";
import { resolveLayout } from "../../clients/ui/src/layout/resolve.ts";
import { savedNoteIsOpen } from "../../clients/ui/src/views/notes-return.ts";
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

function openNotes(state: WorkbenchState, hideSidebar: boolean, reg: RegistrySnapshot = registry): WorkbenchState {
    return reduceWorkbench(state, { type: "layout", action: { type: "openWithRoom", container: notes, tab: "notes", hideSidebar } }, reg);
}

function activate(state: WorkbenchState, tab: string, reg: RegistrySnapshot = registry): WorkbenchState {
    return reduceWorkbench(state, { type: "layout", action: { type: "activateTab", tab } }, reg);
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

test("@core no note open: Notes takes the center and both panes hide, then both come back when another tab is shown", () => {
    let state = openNotes(start(), true);
    expect(centerIds(state)).toContain("notes");
    expect(state.layout.panes.center.active).toBe("notes");
    expect(state.layout.locations.sidebar.visible).toBe(false);
    expect(state.layout.locations.rightPane.visible).toBe(false);
    expect(state.layout.room).toEqual({ tab: "notes", sidebar: true, rightPane: true });
    state = activate(state, "files");
    expect(state.layout.locations.sidebar.visible).toBe(true);
    expect(state.layout.locations.rightPane.visible).toBe(true);
    expect(state.layout.room).toBeUndefined();
});

test("@core a right pane that was already closed stays closed after leaving Notes", () => {
    let state = openNotes(start({ rightPane: false }), true);
    expect(state.layout.room).toEqual({ tab: "notes", sidebar: true, rightPane: false });
    state = activate(state, "files");
    expect(state.layout.locations.rightPane.visible).toBe(false);
    expect(state.layout.locations.sidebar.visible).toBe(true);
});

test("@core with a note open the sidebar stays visible and the right pane closes", () => {
    const state = openNotes(start(), false);
    expect(state.layout.locations.sidebar.visible).toBe(true);
    expect(state.layout.locations.rightPane.visible).toBe(false);
    expect(state.layout.room).toEqual({ tab: "notes", sidebar: false, rightPane: true });
});

test("@core forSave of a state with a room writes both panes visible and no room", () => {
    const state = openNotes(start(), true);
    const saved = forSave(state.layout, () => false);
    expect(saved.room).toBeUndefined();
    expect(saved.locations.sidebar.visible).toBe(true);
    expect(saved.locations.rightPane.visible).toBe(true);
});

test("Notes in the right pane moves to the center without a second Notes tab and the right pane returns only if it was open", () => {
    let state = openNotes(start({ notesIn: "rightPane" }), true);
    expect(noteTabCount(state)).toBe(1);
    expect(state.layout.panes.center.tabs.map((tab) => tab.container)).toContain(notes);
    expect(state.layout.panes.rightPane.tabs.some((tab) => tab.container === notes)).toBe(false);
    state = activate(state, "files");
    expect(state.layout.locations.rightPane.visible).toBe(true);

    let closed = openNotes(start({ notesIn: "rightPane", rightPane: false }), true);
    closed = activate(closed, "files");
    expect(closed.layout.locations.rightPane.visible).toBe(false);
});

test("in a project with a full center Notes still lands in the center and the chat tab stays", () => {
    const projectRegistry: RegistrySnapshot = { ...registry, centerTabs: { max: 4, projectMax: 1, inProject: true } };
    const base = defaultLayout();
    const layout: LayoutState = { ...base, panes: { ...base.panes, center: { tabs: [{ id: "chat", container: "core.chat" }], active: "chat" }, rightPane: { tabs: [] } } };
    let state = initialWorkbenchState(layout, undefined, projectRegistry);
    state = openNotes(state, true, projectRegistry);
    expect(centerIds(state)).toEqual(["chat", "notes"]);
    expect(state.layout.panes.center.active).toBe("notes");
});

test("a full ordinary center with four tabs opens Notes in the center and gives up none of them", () => {
    const fullRegistry: RegistrySnapshot = { ...registry, centerTabs: { max: 4, projectMax: 1, inProject: false } };
    const base = defaultLayout();
    const tabs = ["files", "files1", "files2", "files3"].map((id) => ({ id, container: "core.files" }));
    const layout: LayoutState = { ...base, panes: { ...base.panes, center: { tabs, active: "files" }, rightPane: { tabs: [] } } };
    const state = openNotes(initialWorkbenchState(layout, undefined, fullRegistry), true, fullRegistry);
    expect(centerIds(state)).toContain("notes");
    expect(state.layout.panes.center.tabs).toHaveLength(5);
    expect(state.layout.locations.sidebar.visible).toBe(false);
});

test("the user showing the sidebar in Notes keeps it shown, and hiding it again stays hidden after leaving", () => {
    let state = openNotes(start(), true);
    state = reduceWorkbench(state, { type: "layout", action: { type: "setLocationVisible", location: "sidebar", visible: true } }, registry);
    expect(state.layout.room).toEqual({ tab: "notes", sidebar: false, rightPane: true });
    state = activate(state, "files");
    expect(state.layout.locations.sidebar.visible).toBe(true);

    state = openNotes(start(), true);
    state = reduceWorkbench(state, { type: "layout", action: { type: "setLocationVisible", location: "sidebar", visible: true } }, registry);
    state = reduceWorkbench(state, { type: "layout", action: { type: "setLocationVisible", location: "sidebar", visible: false } }, registry);
    state = activate(state, "files");
    expect(state.layout.locations.sidebar.visible).toBe(false);
});

test("closing Notes, moving Notes to the right pane and going Back each bring the hidden panes back", () => {
    let closed = openNotes(start(), true);
    closed = reduceWorkbench(closed, { type: "layout", action: { type: "closeTab", tab: "notes" } }, registry);
    expect(closed.layout.locations.sidebar.visible).toBe(true);
    expect(closed.layout.locations.rightPane.visible).toBe(true);

    let moved = openNotes(start(), true);
    moved = reduceWorkbench(moved, { type: "layout", action: { type: "moveTabToPane", tab: "notes", area: "rightPane" } }, registry);
    expect(moved.layout.locations.sidebar.visible).toBe(true);
    expect(moved.layout.room).toBeUndefined();

    let back = reduceWorkbench(start(), { type: "router", action: { type: "navigate", route: { kind: "session", agentId: "crow", title: "crow" } } }, registry);
    back = openNotes(back, true);
    expect(currentRoute(back.router)).toMatchObject({ kind: "extension", path: NOTES_PAGE_PATH });
    expect(back.layout.locations.sidebar.visible).toBe(false);
    back = reduceWorkbench(back, { type: "router", action: { type: "back" } }, registry);
    expect(back.layout.locations.sidebar.visible).toBe(true);
    expect(back.layout.locations.rightPane.visible).toBe(true);
});

test("@core Back and Forward into Notes hide the sidebar only when no note is open", () => {
    const window = fakeWindow();
    const run = (state: WorkbenchState, action: WorkbenchAction): WorkbenchState => {
        const next = reduceWorkbench(state, action, registry);
        const room = notesRoomAfterStep(action, () => next, window);
        return room === undefined ? next : reduceWorkbench(next, room, registry);
    };
    const step = (type: "back" | "forward"): WorkbenchAction => ({ type: "router", action: { type } });
    let state = run(start(), { type: "router", action: { type: "navigate", route: { kind: "session", agentId: "crow", title: "crow" } } });
    state = openNotes(state, true);
    state = run(run(state, step("back")), step("forward"));
    expect(state.layout.panes.center.active).toBe("notes");
    expect(state.layout.locations.sidebar.visible).toBe(false);
    state = run(state, step("back"));
    expect(state.layout.locations.sidebar.visible).toBe(true);

    pageTabs.show("notes", `${NOTES_PAGE_PATH}?note=crow%2Fnote`);
    state = run(state, step("forward"));
    expect(state.layout.panes.center.active).toBe("notes");
    expect(state.layout.locations.sidebar.visible).toBe(true);
});

test("@core a new note that is not saved yet counts as an open note", () => {
    pageTabs.visit("notes", `${NOTES_PAGE_PATH}?new=1`);
    expect(isNoteOpen({ id: "notes" }, fakeWindow())).toBe(true);
    expect(isUnsavedNotePlace(`${NOTES_PAGE_PATH}?new=1`)).toBe(true);
    expect(isUnsavedNotePlace(`${NOTES_PAGE_PATH}?note=crow`)).toBe(false);
});

test("clicking Notes again while already in Notes keeps what was hidden", () => {
    let state = openNotes(start(), true);
    state = openNotes(state, true);
    expect(state.layout.room).toEqual({ tab: "notes", sidebar: true, rightPane: true });
    expect(state.layout.locations.sidebar.visible).toBe(false);
    state = activate(state, "files");
    expect(state.layout.locations.sidebar.visible).toBe(true);
    expect(state.layout.locations.rightPane.visible).toBe(true);
});

test("clicking Notes after showing the panes by hand hides them again, and leaving brings both back", () => {
    let state = openNotes(start(), true);
    for (const location of ["sidebar", "rightPane"] as const) {
        state = reduceWorkbench(state, { type: "layout", action: { type: "setLocationVisible", location, visible: true } }, registry);
        state = openNotes(state, true);
        expect(state.layout.locations.sidebar.visible).toBe(false);
        expect(state.layout.locations.rightPane.visible).toBe(false);
    }
    state = activate(state, "files");
    expect(state.layout.locations.sidebar.visible).toBe(true);
    expect(state.layout.locations.rightPane.visible).toBe(true);
});

test("opening a note in Notes after the sidebar was hidden does not show the sidebar", () => {
    let state = openNotes(start(), true);
    state = reduceWorkbench(state, { type: "openItem", itemType: "notes.note", id: "crow/note", area: "center" }, registry);
    expect(state.layout.panes.center.active).toBe("notes");
    expect(state.layout.locations.sidebar.visible).toBe(false);
    expect(state.layout.room).toEqual({ tab: "notes", sidebar: true, rightPane: true });
});

test("the Notes tab with a note is open, with a place that names one, and with no known place falls back to the saved selection", () => {
    const layout = resolveLayout(openNotes(start(), true).layout, registry);
    const tab = pageTabFor(layout, NOTES_PAGE_PATH);
    expect(tab).toBeDefined();
    const window = fakeWindow();

    expect(isNoteOpen(tab, window)).toBe(false);
    expect(isNoteOpen({ ...tab!, item: { type: "notes.note", id: "crow/note" } }, window)).toBe(true);

    pageTabs.show("notes", `${NOTES_PAGE_PATH}?note=crow%2Fnote`);
    expect(isNoteOpen(tab, window)).toBe(true);

    pageTabs.show("notes", NOTES_PAGE_PATH);
    expect(isNoteOpen(tab, window)).toBe(false);

    pageTabs.reset();
    expect(isNoteOpen(undefined, window)).toBe(false);
    window.sessionStorage.setItem("vera.desktop.notes.selection", JSON.stringify({ frame: "notes", id: "crow/note" }));
    expect(isNoteOpen(undefined, window)).toBe(true);
    expect(isNoteOpen(tab, window)).toBe(true);
});

test("saved selection without a note is not open, and an unreadable store is not open", () => {
    const window = fakeWindow();
    window.localStorage.setItem("vera.desktop.notes.selection", JSON.stringify({ frame: "notes", id: null }));
    expect(savedNoteIsOpen(window)).toBe(false);
    expect(savedNoteIsOpen(brokenWindow())).toBe(false);
});

function fakeStorage(): Storage {
    const values = new Map<string, string>();
    return {
        get length() { return values.size; },
        clear: () => values.clear(),
        getItem: (key: string) => values.get(key) ?? null,
        key: (index: number) => [...values.keys()][index] ?? null,
        removeItem: (key: string) => { values.delete(key); },
        setItem: (key: string, value: string) => { values.set(key, value); },
    };
}

function fakeWindow(): Window {
    return { sessionStorage: fakeStorage(), localStorage: fakeStorage() } as unknown as Window;
}

function brokenWindow(): Window {
    const fail = () => { throw new Error("storage is blocked"); };
    return Object.defineProperties({}, {
        sessionStorage: { get: fail },
        localStorage: { get: fail },
    }) as Window;
}

test("@core going Back from Notes to the Library brings the sidebar back", () => {
    let state = reduceWorkbench(start(), { type: "router", action: { type: "navigate", route: { kind: "library" } } }, registry);
    state = openNotes(state, true);
    expect(state.layout.locations.sidebar.visible).toBe(false);
    state = reduceWorkbench(state, { type: "router", action: { type: "back" } }, registry);
    expect(currentRoute(state.router).kind).toBe("library");
    expect(state.layout.locations.sidebar.visible).toBe(true);
});
