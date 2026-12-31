import { afterEach, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { LayoutStore, layoutPath } from "../../clients/desktop/src/layout-store.ts";
import { defaultLayout, LOCATION_SIZES, MAX_TABS, type LayoutState } from "../../clients/ui/src/layout/model.ts";
import { reduceLayout } from "../../clients/ui/src/layout/reducer.ts";
import { resolveLayout } from "../../clients/ui/src/layout/resolve.ts";
import { forSave, parseLayout } from "../../clients/ui/src/layout/saved.ts";
import { pageKinds } from "../../clients/ui/src/pagepane/kinds.ts";
import { parseSessionRoute, currentRoute } from "../../clients/ui/src/pages/routes.ts";
import { PANE_KINDS } from "../../clients/ui/src/registry/core.ts";
import { initialWorkbenchState, storedWorkbenchSession } from "../../clients/ui/src/workbench/state.ts";

const homes: string[] = [];

function trialHome(): string {
    const home = mkdtempSync(join(tmpdir(), "vera-layout-store-"));
    homes.push(home);
    return home;
}

afterEach(() => {
    for (const home of homes.splice(0)) rmSync(home, { recursive: true, force: true });
});

const REGISTRY = {
    containers: [{ id: "c.a", title: "A", icon: "view", location: "sidebar" as const }],
    views: [{ id: "v.a", title: "A", container: "c.a" }],
};

function moved(): LayoutState {
    return reduceLayout(
        reduceLayout(defaultLayout(), { type: "moveView", view: "v.a", to: { location: "panel" } }, REGISTRY),
        { type: "resizeLocation", location: "sidebar", size: 300 },
        REGISTRY,
    );
}

test("@core the layout lives in the desktop directory of the home", () => {
    const home = trialHome();
    expect(layoutPath(home)).toBe(join(home, "machine", "desktop", "layout.json"));
    expect(layoutPath(home)).not.toBe(layoutPath(trialHome()));
});

test("@core a saved layout reads back unchanged from a real file", () => {
    const home = trialHome();
    const store = new LayoutStore(layoutPath(home));
    expect(store.load()).toBeUndefined();
    const layout = moved();
    expect(store.save(layout)).toBe(true);
    expect(JSON.parse(readFileSync(layoutPath(home), "utf8")).version).toBe(2);
    expect(new LayoutStore(layoutPath(home)).load()).toEqual(layout);
});

test("the Arc group collapse choice survives layout saves and older layouts start expanded", () => {
    const home = trialHome();
    const path = layoutPath(home);
    const store = new LayoutStore(path);
    const base = defaultLayout();
    expect(base.arcGroupCollapsed).toBe(false);
    const collapsed = reduceLayout(base, { type: "toggleArcGroup" }, REGISTRY);
    expect(resolveLayout(collapsed, REGISTRY).arcGroupCollapsed).toBe(true);
    expect(store.save(forSave(collapsed, () => false))).toBe(true);
    expect(JSON.parse(readFileSync(path, "utf8")).arcGroupCollapsed).toBe(true);
    const loaded = new LayoutStore(path).load()!;
    expect(loaded.arcGroupCollapsed).toBe(true);
    expect(new LayoutStore(layoutPath(trialHome())).load()).toBeUndefined();
    expect(reduceLayout(loaded, { type: "setArcGroupCollapsed", collapsed: true }, REGISTRY)).toBe(loaded);
    expect(reduceLayout(loaded, { type: "setArcGroupCollapsed", collapsed: false }, REGISTRY).arcGroupCollapsed).toBe(false);
    const expanded = reduceLayout(loaded, { type: "toggleArcGroup" }, REGISTRY);
    expect(expanded.arcGroupCollapsed).toBe(false);
    expect(store.save(expanded)).toBe(true);
    expect(new LayoutStore(path).load()?.arcGroupCollapsed).toBe(false);
    expect(reduceLayout(collapsed, { type: "resetLayout" }, REGISTRY).arcGroupCollapsed).toBe(false);

    const { arcGroupCollapsed: _oldField, ...olderLayout } = collapsed;
    writeFileSync(path, JSON.stringify(olderLayout));
    expect(new LayoutStore(path).load()?.arcGroupCollapsed).toBe(false);
    for (const invalid of ["true", 1, null, [], {}]) {
        expect(parseLayout({ ...olderLayout, arcGroupCollapsed: invalid })?.arcGroupCollapsed).toBe(false);
    }
});

test("a missing file is defaults and leaves nothing behind", () => {
    const home = trialHome();
    expect(new LayoutStore(layoutPath(home)).load()).toBeUndefined();
    expect(existsSync(join(home, "machine", "desktop"))).toBe(false);
});

test("@core a corrupt file is kept aside as layout.json.bad and defaults are used", () => {
    const home = trialHome();
    const path = layoutPath(home);
    mkdirSync(join(home, "machine", "desktop"), { recursive: true });
    writeFileSync(path, "{ not json");
    const store = new LayoutStore(path);
    expect(store.load()).toBeUndefined();
    expect(existsSync(path)).toBe(false);
    expect(readFileSync(`${path}.bad`, "utf8")).toBe("{ not json");
    expect(store.save(moved())).toBe(true);
    expect(store.load()).toEqual(moved());
});

test("a layout of another version or shape is kept aside", () => {
    for (const text of ["[]", "null", JSON.stringify({ version: 3 }), JSON.stringify({ locations: {} })]) {
        const home = trialHome();
        const path = layoutPath(home);
        mkdirSync(join(home, "machine", "desktop"), { recursive: true });
        writeFileSync(path, text);
        expect(new LayoutStore(path).load()).toBeUndefined();
        expect(readFileSync(`${path}.bad`, "utf8")).toBe(text);
    }
});

test("a file over the size cap is kept aside", () => {
    const home = trialHome();
    const path = layoutPath(home);
    mkdirSync(join(home, "machine", "desktop"), { recursive: true });
    writeFileSync(path, JSON.stringify({ version: 1, pad: "x".repeat(300_000) }));
    expect(new LayoutStore(path).load()).toBeUndefined();
    expect(existsSync(`${path}.bad`)).toBe(true);
});

test("@core ids nothing registers any more stay in the file", () => {
    const home = trialHome();
    const layout: LayoutState = {
        ...defaultLayout(),
        viewContainer: { "ext.view": "ext.box" },
        containerLocation: { "ext.box": "panel" },
        hiddenViews: ["ext.view"],
        viewOrder: { "ext.box": ["ext.view"] },
    };
    const store = new LayoutStore(layoutPath(home));
    expect(store.save(layout)).toBe(true);
    expect(store.load()).toEqual(layout);
});

test("@core a save replaces the file whole and leaves no temp file", () => {
    const home = trialHome();
    const store = new LayoutStore(layoutPath(home));
    expect(store.save(defaultLayout())).toBe(true);
    expect(store.save(moved())).toBe(true);
    expect(readdirSync(join(home, "machine", "desktop"))).toEqual(["layout.json"]);
    expect(store.load()).toEqual(moved());
});

test("a save that cannot be written keeps the previous file and leaves no temp file", () => {
    const home = trialHome();
    const path = layoutPath(home);
    const store = new LayoutStore(path);
    expect(store.save(moved())).toBe(true);
    expect(store.save({ version: 9 })).toBe(false);
    expect(store.load()).toEqual(moved());

    const blocked = trialHome();
    mkdirSync(join(blocked, "machine", "desktop", "layout.json"), { recursive: true });
    expect(new LayoutStore(layoutPath(blocked)).save(moved())).toBe(false);
    expect(readdirSync(join(blocked, "machine", "desktop"))).toEqual(["layout.json"]);
});

test("wrong fields inside a readable layout fall back one by one", () => {
    const layout = parseLayout({
        version: 1,
        locations: {
            sidebar: { visible: "yes", size: 99999 },
            rightPane: { visible: true, size: "wide" },
            panel: 7,
        },
        containerLocation: { a: "nowhere", b: "panel", "": "panel" },
        containerOrder: { sidebar: ["x", 3, "x", "y"] },
        viewContainer: { v: 4, w: "c" },
        hiddenViews: "no",
        collapsedViews: ["v"],
        generated: { g: { title: "T", icon: "i" }, h: { title: 1 } },
    })!;
    expect(layout.locations.sidebar).toEqual({ visible: true, size: LOCATION_SIZES.sidebar.max });
    expect(layout.locations.rightPane).toEqual({ visible: true, size: LOCATION_SIZES.rightPane.initial });
    expect(layout.locations.panel).toEqual(defaultLayout().locations.panel);
    expect(layout.containerLocation).toEqual({ b: "panel" });
    expect(layout.containerOrder.sidebar).toEqual(["x", "y"]);
    expect(layout.viewContainer).toEqual({ w: "c" });
    expect(layout.hiddenViews).toEqual([]);
    expect(layout.collapsedViews).toEqual(["v"]);
    expect(layout.generated).toEqual({ g: { title: "T", icon: "i" } });
});

test("a layout naming thousands of ids is cut to a bounded size", () => {
    const ids = Array.from({ length: 5000 }, (_, index) => `v.${index}`);
    expect(parseLayout({ version: 1, hiddenViews: ids })!.hiddenViews.length).toBeLessThanOrEqual(512);
});

function writeSaved(home: string, saved: unknown): string {
    const path = layoutPath(home);
    mkdirSync(join(home, "machine", "desktop"), { recursive: true });
    writeFileSync(path, JSON.stringify(saved));
    return path;
}

const SAVED_BEFORE_TABS = {
    version: 1,
    locations: {
        sidebar: { visible: true, size: 256 },
        rightPane: { visible: true, size: 440, active: "core.plan" },
        panel: { visible: false, size: 240 },
    },
    containerLocation: {},
    containerOrder: { sidebar: [], rightPane: ["core.files", "core.plan"], panel: [] },
    viewContainer: {},
    viewOrder: {},
    hiddenContainers: [],
    hiddenViews: [],
    collapsedViews: [],
    generated: {},
};

const PANE_REGISTRY = {
    containers: [
        { id: "core.files", title: "Files", icon: "files", location: "rightPane" as const },
        { id: "core.plan", title: "Plan", icon: "plan", location: "rightPane" as const },
        { id: "core.browser", title: "Browser", icon: "browser", location: "rightPane" as const, transientTabs: true },
    ],
    views: [
        { id: "v.files", title: "Files", container: "core.files" },
        { id: "v.plan", title: "Plan", container: "core.plan" },
        { id: "v.browser", title: "Browser", container: "core.browser" },
    ],
};

function withTabs(...containers: string[]): LayoutState {
    return containers.reduce(
        (state, container) => reduceLayout(state, { type: "openTab", container }, PANE_REGISTRY),
        defaultLayout(),
    );
}

const keepsOut = (container: string): boolean => container === "core.browser";

test("@core the pane's tabs are saved and read back from a real file, duplicates and order included", () => {
    const home = trialHome();
    const store = new LayoutStore(layoutPath(home));
    const layout = reduceLayout(withTabs("core.plan", "core.files", "core.plan"), { type: "activateTab", tab: "tab.2" }, PANE_REGISTRY);
    expect(layout.panes.rightPane.tabs.map((tab) => tab.container)).toEqual(["core.plan", "core.files", "core.plan"]);
    expect(store.save(layout)).toBe(true);
    expect(JSON.parse(readFileSync(layoutPath(home), "utf8")).panes.rightPane.tabs).toEqual(layout.panes.rightPane.tabs);
    const loaded = new LayoutStore(layoutPath(home)).load()!;
    expect(loaded).toEqual(layout);
    expect(resolveLayout(loaded, PANE_REGISTRY).locations.rightPane.activeTab?.id).toBe("tab.2");
    expect(store.save(defaultLayout())).toBe(true);
    expect(new LayoutStore(layoutPath(home)).load()?.panes.rightPane.tabs).toEqual([]);
});

test("@core Browser tabs are not written, and the saved active tab moves to a neighbour", () => {
    const home = trialHome();
    const store = new LayoutStore(layoutPath(home));
    const layout = withTabs("core.files", "core.browser", "core.browser", "core.plan");
    const active = reduceLayout(layout, { type: "activateTab", tab: "tab.3" }, PANE_REGISTRY);
    expect(store.save(forSave(active, keepsOut))).toBe(true);
    const text = readFileSync(layoutPath(home), "utf8");
    expect(text).not.toContain("core.browser");
    const loaded = new LayoutStore(layoutPath(home)).load()!;
    expect(loaded.panes.rightPane.tabs.map((tab) => tab.container)).toEqual(["core.files", "core.plan"]);
    const right = resolveLayout(loaded, PANE_REGISTRY).locations.rightPane;
    expect(right.activeTab?.container.id).toBe("core.plan");
    expect(forSave(layout, () => false)).toBe(layout);
});

test("@core a layout saved before tabs loads with one tab for its active right-pane container", () => {
    const home = trialHome();
    const loaded = new LayoutStore(writeSaved(home, SAVED_BEFORE_TABS)).load()!;
    expect(loaded.panes.rightPane.tabs).toEqual([{ id: "tab.1", container: "core.plan" }]);
    expect(loaded.locations.rightPane).toEqual({ visible: true, size: 440 });
    expect(loaded.panes.rightPane.active).toBe("tab.1");
    expect(loaded.containerOrder.rightPane).toEqual(["core.files", "core.plan"]);
    const right = resolveLayout(loaded, PANE_REGISTRY).locations.rightPane;
    expect(right.containers.map((container) => container.id)).toEqual(["core.files", "core.plan", "core.browser"]);
    expect(right.tabs.map((tab) => tab.container.id)).toEqual(["core.plan"]);
    expect(right.activeTab?.container.id).toBe("core.plan");
    expect(right.active?.id).toBe("core.plan");
    const next = reduceLayout(loaded, { type: "openTab", container: "core.plan" }, PANE_REGISTRY);
    expect(next.panes.rightPane.tabs.map((tab) => tab.id)).toEqual(["tab.1", "tab.2"]);
});

test("a layout saved before tabs, with no active right-pane container, loads with no tab", () => {
    const home = trialHome();
    const withoutActive = { ...SAVED_BEFORE_TABS, locations: { ...SAVED_BEFORE_TABS.locations, rightPane: { visible: true, size: 440 } } };
    const loaded = new LayoutStore(writeSaved(home, withoutActive)).load()!;
    expect(loaded.panes.rightPane.tabs).toEqual([]);
    expect(loaded.panes.rightPane.active).toBeUndefined();
});

test("a saved empty tab list stays empty even when an active id is recorded", () => {
    const home = trialHome();
    const loaded = new LayoutStore(writeSaved(home, { ...SAVED_BEFORE_TABS, tabs: [] })).load()!;
    expect(loaded.panes.rightPane.tabs).toEqual([]);
    expect(loaded.panes.rightPane.active).toBeUndefined();
});

test("a damaged tab list falls back to no tabs, bad entries are skipped and a long list is cut", () => {
    expect(parseLayout({ version: 1, tabs: "tab.1" })!.panes.rightPane.tabs).toEqual([]);
    const parsed = parseLayout({
        version: 1,
        tabs: [{ id: "tab.4", container: "a" }, 3, { id: "tab.4", container: "b" }, { id: "", container: "c" }, { id: "tab.9", container: "d" }],
        tabSeq: 2,
    })!;
    expect(parsed.panes.rightPane.tabs).toEqual([{ id: "tab.4", container: "a" }, { id: "tab.9", container: "d" }]);
    expect(parsed.tabSeq).toBe(9);
    const many = Array.from({ length: 5000 }, (_, index) => ({ id: `tab.${index + 1}`, container: "c" }));
    expect(parseLayout({ version: 1, tabs: many })!.panes.rightPane.tabs.length).toBeLessThanOrEqual(MAX_TABS);
});

const transientKinds = new Set([...PANE_KINDS, ...pageKinds([])].filter((kind) => kind.transientTabs).map((kind) => kind.id));
const isTransient = (container: string): boolean => transientKinds.has(container);

test("@core durable center and right placements round-trip through the real layout store", () => {
    const home = trialHome();
    const path = layoutPath(home);
    const layout: LayoutState = {
        ...withTabs("core.files", "core.plan"),
        panes: { ...withTabs("core.files", "core.plan").panes, center: { tabs: [{ id: "tab.40", container: "page:/x/crow/notes" }], active: "tab.40" } },
        tabSeq: 40,
        containerOrder: { sidebar: [], rightPane: ["core.plan", "core.files"], panel: [] },
    };
    expect(new LayoutStore(path).save(forSave(layout, isTransient))).toBe(true);
    const written = JSON.parse(readFileSync(path, "utf8"));
    expect(written.panes).toEqual(layout.panes);
    const loaded = new LayoutStore(path).load()!;
    expect(loaded).toEqual(layout);
    expect(loaded.containerOrder.rightPane).toEqual(["core.plan", "core.files"]);
});

test("@core transient center placements are omitted from real saved layouts", () => {
    for (const container of ["core.chat", "core.browser", "core.subagents", "page.generic"]) {
        const path = layoutPath(trialHome());
        const layout: LayoutState = {
            ...withTabs("core.files"),
            panes: { ...withTabs("core.files").panes, center: { tabs: [{ id: "tab.20", container, ...(container === "core.chat" ? { restoreSession: true as const } : {}) }], active: "tab.20" } },
        };
        expect(new LayoutStore(path).save(forSave(layout, isTransient))).toBe(true);
        const text = readFileSync(path, "utf8");
        expect(JSON.parse(text).panes.center.tabs).toEqual([]);
        expect(new LayoutStore(path).load()!.panes.center.tabs).toEqual([]);
        expect(new LayoutStore(path).load()!.panes.rightPane.tabs).toEqual(layout.panes.rightPane.tabs);
    }
});

test("transient right tabs are stripped and the active durable neighbor survives a real save", () => {
    const path = layoutPath(trialHome());
    const layout: LayoutState = {
        ...defaultLayout(),
        panes: { center: { tabs: [{ id: "center", container: "page:/usage" }], active: "center" }, rightPane: { active: "page", tabs: [
            { id: "files", container: "core.files" },
            { id: "help", container: "core.chat" },
            { id: "page", container: "page.generic" },
            { id: "plan", container: "core.plan" },
        ] } },
        recentTabs: ["page", "help", "plan", "files"],
        locations: { ...defaultLayout().locations, rightPane: { visible: true, size: 440 } },
    };
    expect(new LayoutStore(path).save(forSave(layout, isTransient))).toBe(true);
    const loaded = new LayoutStore(path).load()!;
    expect(loaded.panes.center).toEqual(layout.panes.center);
    expect(loaded.panes.rightPane.tabs.map((tab) => tab.id)).toEqual(["files", "plan"]);
    expect(loaded.panes.rightPane.active).toBe("plan");
    expect(loaded.recentTabs).toEqual(["plan", "files"]);
});

test("@core a damaged center field drops only itself", () => {
    const right = [{ id: "tab.8", container: "core.files" }];
    const badCenters: unknown[] = [
        null, 3, [], {}, { id: "", container: "page:/usage" },
        { id: "x".repeat(257), container: "page:/usage" },
        { id: "tab.9", container: "" },
    ];
    for (const center of badCenters) {
        const path = writeSaved(trialHome(), { version: 1, tabs: right, center });
        const loaded = new LayoutStore(path).load()!;
        expect(loaded.panes.center.tabs).toEqual([]);
        expect(loaded.panes.rightPane.tabs).toEqual(right);
        expect(existsSync(`${path}.bad`)).toBe(false);
    }
    for (const container of ["page:usage", "page://outside", "page:/usage?query=1", "page:/usage#fragment", "core.chat", "page.generic", "unknown.kind"]) {
        const loaded = new LayoutStore(writeSaved(trialHome(), { version: 1, tabs: right, center: { id: "tab.9", container } })).load()!;
        expect(loaded.panes.center.tabs).toEqual([{ id: "tab.9", container }]);
        expect(loaded.panes.rightPane.tabs).toEqual(right);
    }
    const duplicate = new LayoutStore(writeSaved(trialHome(), { version: 1, tabs: right, center: { id: "tab.8", container: "page:/usage" } })).load()!;
    expect(duplicate.panes.center.tabs).toEqual([{ id: "tab.8", container: "page:/usage" }]);
    expect(duplicate.panes.rightPane.tabs).toEqual([]);
});

test("a missing center keeps v1 and pre-tab layouts unchanged and centers reserve their ids", () => {
    const old = new LayoutStore(writeSaved(trialHome(), SAVED_BEFORE_TABS)).load()!;
    expect(old.panes.center.tabs).toEqual([]);
    expect(old.panes.rightPane.tabs).toEqual([{ id: "tab.1", container: "core.plan" }]);
    const tabbed = new LayoutStore(writeSaved(trialHome(), { version: 1, tabs: [{ id: "tab.2", container: "core.files" }] })).load()!;
    expect(tabbed.panes.center.tabs).toEqual([]);
    expect(tabbed.panes.rightPane.tabs).toEqual([{ id: "tab.2", container: "core.files" }]);
    const center = parseLayout({ version: 1, center: { id: "tab.40", container: "page:/usage" }, tabSeq: 2 })!;
    expect(center.tabSeq).toBe(40);
    const huge = parseLayout({ version: 1, center: { id: `tab.${"9".repeat(250)}`, container: "page:/usage" } })!;
    expect(Number.isSafeInteger(huge.tabSeq)).toBe(true);
});

test("@core a saved layout that hid Chat restores Chat and keeps the rest of the layout", () => {
    const saved: LayoutState = {
        ...moved(),
        hiddenContainers: ["core.chat", "c.a"],
        hiddenViews: ["v.other"],
        containerOrder: { sidebar: ["c.a"], rightPane: ["core.chat"], panel: [] },
        arcGroupCollapsed: true,
    };
    const loaded = new LayoutStore(writeSaved(trialHome(), saved)).load()!;
    expect(loaded.hiddenContainers).toEqual(["c.a"]);
    expect(loaded).toEqual({ ...saved, hiddenContainers: ["c.a"] });
});

test("@core a restored durable center page takes precedence over a stored session route", () => {
    const path = layoutPath(trialHome());
    const base = withTabs("core.files");
    const saved: LayoutState = { ...base, panes: { ...base.panes, center: { tabs: [{ id: "tab.10", container: "page:/usage" }], active: "tab.10" } }, tabSeq: 10 };
    expect(new LayoutStore(path).save(forSave(saved, isTransient))).toBe(true);
    const layout = new LayoutStore(path).load()!;
    const session = parseSessionRoute(JSON.stringify({ kind: "session", agentId: "crow", title: "Crow map" }))!;
    const registry = {
        containers: [{ id: "page:/usage", title: "Usage", icon: "page", location: "rightPane" as const }],
        views: [{ id: "page:/usage", title: "Usage", container: "page:/usage" }],
    };
    const restored = initialWorkbenchState(layout, session, registry);
    expect(restored.layout.panes).toEqual(saved.panes);
    expect(currentRoute(restored.router)).toMatchObject({ kind: "extension", path: "/usage", title: "Usage" });
    expect(storedWorkbenchSession(restored)).toBeUndefined();
    const unavailable = initialWorkbenchState(layout, session);
    expect(unavailable.layout.panes.center).toEqual(saved.panes.center);
    expect(currentRoute(unavailable.router)).toMatchObject({ kind: "extension", path: "/usage", title: "/usage" });
    const withoutCenter = initialWorkbenchState(parseLayout({ ...layout, panes: { ...layout.panes, center: { tabs: [{ id: "", container: "page:/usage" }] } } })!, session, registry);
    expect(currentRoute(withoutCenter.router)).toEqual(session);
    expect(storedWorkbenchSession(withoutCenter)).toBe(JSON.stringify(session));
});
