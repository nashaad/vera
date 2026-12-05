import { describe, expect, test } from "bun:test";
import { defaultLayout, type RegistrySnapshot } from "../layout/model.ts";
import { ROUTE_PANE_KIND, SETTINGS_PANE_KIND } from "../pages/pane-route.ts";
import { INITIAL_ROUTER } from "../pages/routes.ts";
import { contentDropIntent } from "./content-drop.ts";
import { itemRoute, registerItemType } from "./item-registry.ts";
import { reduceWorkbench, type WorkbenchState } from "./state.ts";

const registry: RegistrySnapshot = {
    containers: [
        { id: ROUTE_PANE_KIND, title: "Page", icon: "page", location: "rightPane", maxTabs: 2 },
        { id: SETTINGS_PANE_KIND, title: "Settings", icon: "settings", location: "rightPane" },
        { id: "page:/x/vera.notes/notes", title: "Notes", icon: "page", location: "rightPane", maxTabs: 3 },
    ],
    views: [
        { id: ROUTE_PANE_KIND, title: "Page", container: ROUTE_PANE_KIND },
        { id: SETTINGS_PANE_KIND, title: "Settings", container: SETTINGS_PANE_KIND },
        { id: "page:/x/vera.notes/notes", title: "Notes", container: "page:/x/vera.notes/notes" },
    ],
};
const initial = (): WorkbenchState => ({ layout: defaultLayout(), router: INITIAL_ROUTER });
const drop = (state: WorkbenchState, itemType: string, id: string, area: "center" | "rightPane", index?: number) =>
    reduceWorkbench(state, { type: "openItem", itemType, id, area, index }, registry);

describe("workbench item drops", () => {
    test("registers and validates routes", () => {
        expect(itemRoute("arc.task", "mbp-82")).toEqual({ kind: "arcTask", taskId: "mbp-82" });
        expect(itemRoute("arc.task", "")).toBeUndefined();
        expect(itemRoute("unknown", "x")).toBeUndefined();
        const remove = registerItemType("test.item", () => ({ kind: "home" }));
        expect(itemRoute("test.item", "x")).toEqual({ kind: "home" });
        expect(() => registerItemType("test.item", () => ({ kind: "home" }))).toThrow();
        remove();
        expect(itemRoute("test.item", "x")).toBeUndefined();
    });

    test("opens and reuses a task in the requested pane", () => {
        const first = drop(initial(), "arc.task", "mbp-82", "center");
        const tab = first.layout.panes.center.tabs[0]!;
        const moved = drop(first, "arc.task", "mbp-82", "rightPane");
        expect(moved.layout.panes.center.tabs).toHaveLength(0);
        expect(moved.layout.panes.rightPane.tabs).toEqual([tab]);
        expect(moved.layout.panes.rightPane.active).toBe(tab.id);
        expect(drop(moved, "arc.task", "mbp-82", "rightPane").layout.panes.rightPane.tabs).toHaveLength(1);
    });

    test("preserves sessions and reorders existing tabs without applying kind caps", () => {
        let state = drop(initial(), "arc.task", "a", "center");
        state = drop(state, "arc.task", "b", "center");
        const [a, b] = state.layout.panes.center.tabs;
        expect(drop(state, "arc.task", "c", "rightPane")).toBe(state);
        state = drop(state, "pane.tab", a!.id, "rightPane", 0);
        expect(state.layout.panes.rightPane.tabs).toEqual([a!]);
        expect(state.layout.panes.center.tabs).toEqual([b!]);
        state = drop(state, "pane.tab", b!.id, "rightPane", 0);
        expect(state.layout.panes.rightPane.tabs).toEqual([b!, a!]);
        state = drop(state, "pane.tab", a!.id, "rightPane", 0);
        expect(state.layout.panes.rightPane.tabs).toEqual([a!, b!]);
    });

    test("opens a note in its own tab and moves the same tab between areas", () => {
        let state = reduceWorkbench(initial(), { type: "layout", action: {
            type: "openTab", area: "center", container: "page:/x/vera.notes/notes", tab: "notes",
        } }, registry);
        state = drop(state, "notes.note", "crow/note", "rightPane");
        const note = state.layout.panes.rightPane.tabs[0]!;
        expect(note).toMatchObject({ container: "page:/x/vera.notes/notes", item: { type: "notes.note", id: "crow/note" } });
        expect(state.layout.panes.center.tabs.map((tab) => tab.id)).toEqual(["notes"]);
        state = drop(state, "notes.note", "crow/note", "center");
        expect(state.layout.panes.rightPane.tabs).toHaveLength(0);
        expect(state.layout.panes.center.tabs.filter((tab) => tab.id === note.id)).toEqual([note]);
        expect(state.layout.panes.center.active).toBe(note.id);
        expect(drop(state, "notes.note", "crow/note", "center").layout.panes.center.tabs).toHaveLength(2);
    });

    test("dropping an already active note requests focus again", () => {
        const opened = drop(initial(), "notes.note", "crow/note", "rightPane");
        const id = opened.layout.panes.rightPane.active!;
        const focused = drop(opened, "notes.note", "crow/note", "rightPane");
        expect(focused).not.toBe(opened);
        expect(focused.layout).toBe(opened.layout);
        expect(focused.focus).toEqual({ tab: id, item: true });
        expect(focused.focus).not.toBe(opened.focus);
    });

    test("ordinary Notes navigation does not reuse a dedicated note tab", () => {
        const opened = drop(initial(), "notes.note", "crow/note", "center");
        const navigated = reduceWorkbench(opened, { type: "router", action: { type: "navigate", route: {
            kind: "extension", path: "/x/vera.notes/notes", title: "Notes",
        } } }, registry);
        expect(navigated.layout.panes.center.tabs).toHaveLength(2);
        expect(navigated.layout.panes.center.tabs[0]?.item).toEqual({ type: "notes.note", id: "crow/note" });
        expect(navigated.layout.panes.center.tabs[1]?.item).toBeUndefined();
        expect(navigated.layout.panes.center.active).toBe(navigated.layout.panes.center.tabs[1]?.id);
    });

    test("rejects settings to the right and stale or unregistered items", () => {
        const state = reduceWorkbench(initial(), { type: "router", action: { type: "navigate", route: { kind: "settings" } } }, registry);
        const settings = state.layout.panes.center.active!;
        expect(drop(state, "pane.tab", settings, "rightPane")).toBe(state);
        expect(drop(state, "pane.tab", "missing", "rightPane")).toBe(state);
        expect(drop(state, "unknown", "x", "center")).toBe(state);
        expect(contentDropIntent({ kind: "item", type: "arc.task", id: "x" }, { destination: "center", visible: false, accepted: true })).toBeUndefined();
    });
});
