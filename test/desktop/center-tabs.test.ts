import { expect, test } from "bun:test";

import { addedTab, centerLimit, centerPlacement, centerTabsPolicy, leastRecentCenterTab, trimCenterTabs } from "../../clients/ui/src/layout/center-tabs.ts";
import { parseCenterTabsConfig } from "../../clients/ui/src/layout/center-config.ts";
import { defaultLayout, MAX_TABS, type CenterTabsPolicy, type LayoutState, type RegistrySnapshot } from "../../clients/ui/src/layout/model.ts";
import { reduceLayout, type LayoutAction } from "../../clients/ui/src/layout/reducer.ts";
import { restoreSavedLayout } from "../../clients/ui/src/layout/restore.ts";
import { resolveLayout } from "../../clients/ui/src/layout/resolve.ts";
import { forSave, parseLayout } from "../../clients/ui/src/layout/saved.ts";
import { chatTabs } from "../../clients/ui/src/chat/store.ts";
import { SETTINGS_PANE_KIND } from "../../clients/ui/src/pages/pane-route.ts";
import { CORE_CONTAINERS } from "../../clients/ui/src/registry/core.ts";

const BASE: RegistrySnapshot = {
    containers: [
        { id: "c.a", title: "A", icon: "a", location: "rightPane" },
        { id: "c.once", title: "Once", icon: "once", location: "rightPane", maxTabs: 1 },
        { id: CORE_CONTAINERS.chat, title: "Chat", icon: "chat", location: "rightPane" },
        { id: SETTINGS_PANE_KIND, title: "Settings", icon: "settings", location: "rightPane" },
    ],
    views: [
        { id: "v.a", title: "A", container: "c.a" },
        { id: "v.once", title: "Once", container: "c.once" },
        { id: "v.chat", title: "Chat", container: CORE_CONTAINERS.chat },
        { id: "v.settings", title: "Settings", container: SETTINGS_PANE_KIND },
    ],
};

function policy(max: number, projectMax = 1, inProject = false): CenterTabsPolicy {
    return { max, projectMax, inProject };
}

function registry(centerTabs?: CenterTabsPolicy): RegistrySnapshot {
    return centerTabs === undefined ? BASE : { ...BASE, centerTabs };
}

function run(state: LayoutState, centerTabs: CenterTabsPolicy | undefined, ...actions: LayoutAction[]): LayoutState {
    return actions.reduce((next, action) => reduceLayout(next, action, registry(centerTabs)), state);
}

function open(id: string, container = "c.a"): LayoutAction {
    return { type: "openTab", area: "center", container, tab: id };
}

function center(state: LayoutState): string[] {
    return state.panes.center.tabs.map((tab) => tab.id);
}

function side(state: LayoutState): string[] {
    return state.panes.rightPane.tabs.map((tab) => tab.id);
}

function activate(tab: string): LayoutAction {
    return { type: "activateTab", tab };
}

test("@core the center limit comes from the policy and is 16 without one", () => {
    expect(centerLimit(undefined)).toBe(MAX_TABS);
    expect(centerLimit(policy(4, 1, false))).toBe(4);
    expect(centerLimit(policy(4, 1, true))).toBe(1);
    expect(centerLimit(policy(6, 3, true))).toBe(3);
});

test("@core desktop.centerTabs takes 4 and 1 unless a whole number from 1 to 16 is given", () => {
    expect(parseCenterTabsConfig(undefined)).toEqual({ max: 4, projectMax: 1 });
    expect(parseCenterTabsConfig({ max: 16, projectMax: 2 })).toEqual({ max: 16, projectMax: 2 });
    expect(parseCenterTabsConfig({ max: 0, projectMax: 17 })).toEqual({ max: 4, projectMax: 1 });
    expect(parseCenterTabsConfig({ max: 2.5, projectMax: "3" })).toEqual({ max: 4, projectMax: 1 });
    expect(parseCenterTabsConfig({ max: 3 })).toEqual({ max: 3, projectMax: 1 });
    expect(parseCenterTabsConfig([4])).toEqual({ max: 4, projectMax: 1 });
    expect(centerTabsPolicy({ max: 5, projectMax: 2 }, true)).toEqual({ max: 5, projectMax: 2, inProject: true });
});

test("@core a center below its limit opens tabs in place", () => {
    const state = run(defaultLayout(), policy(3), open("t1"), open("t2"), open("t3"));
    expect(center(state)).toEqual(["t1", "t2", "t3"]);
    expect(state.panes.center.active).toBe("t3");
});

test("@core a full center gives its least recently used tab's place to the new tab instead of refusing", () => {
    const full = run(defaultLayout(), policy(3), open("t1"), open("t2"), open("t3"), activate("t1"), activate("t3"));
    // Most recent first: t3, t1, t2.
    const next = run(full, policy(3), open("t4"));
    expect(center(next)).toEqual(["t1", "t4", "t3"]);
    expect(next.panes.center.active).toBe("t4");
    expect(next.recentTabs).not.toContain("t2");
});

test("@core a full center never gives up the tab that is shown", () => {
    const full = run(defaultLayout(), policy(2), open("t1"), open("t2"), activate("t1"));
    const next = run(full, policy(2), open("t3"));
    expect(center(next)).toEqual(["t1", "t3"]);
});

test("@core a limit of 1 replaces the only tab", () => {
    const one = run(defaultLayout(), policy(1), open("t1"));
    const next = run(one, policy(1), open("t2"));
    expect(center(next)).toEqual(["t2"]);
    expect(next.panes.center.active).toBe("t2");
    expect(side(next)).toEqual([]);
});

test("@core a background open at a full center still keeps the shown tab in front", () => {
    const full = run(defaultLayout(), policy(2), open("t1"), open("t2"));
    const next = run(full, policy(2), { type: "openTab", area: "center", container: "c.a", tab: "t3", background: true });
    expect(center(next)).toHaveLength(2);
    expect(next.panes.center.active).toBe("t2");
    expect(center(next)).toContain("t3");
});

test("@core chat tabs count toward the center limit", () => {
    const state = run(defaultLayout(), policy(2),
        open("c1", CORE_CONTAINERS.chat), open("c2", CORE_CONTAINERS.chat), open("c3", CORE_CONTAINERS.chat));
    expect(center(state)).toHaveLength(2);
    expect(center(state)).toContain("c3");
});

test("@core without a policy the center keeps its 16 tab cap and the chat exemption", () => {
    const state = Array.from({ length: MAX_TABS }).reduce<LayoutState>((next, _, index) => run(next, undefined, open(`t${index}`)), defaultLayout());
    expect(run(state, undefined, open("extra"))).toBe(state);
    expect(center(run(state, undefined, open("chat", CORE_CONTAINERS.chat)))).toHaveLength(MAX_TABS + 1);
});

test("@core at a limit of 16 the center holds 16 tabs and then reuses the oldest", () => {
    const state = Array.from({ length: MAX_TABS }).reduce<LayoutState>((next, _, index) => run(next, policy(MAX_TABS), open(`t${index}`)), defaultLayout());
    expect(center(state)).toHaveLength(MAX_TABS);
    const next = run(state, policy(MAX_TABS), open("extra"));
    expect(center(next)).toHaveLength(MAX_TABS);
    expect(center(next)).toContain("extra");
    expect(center(next)).not.toContain("t0");
});

test("@core in a project a full center sends the open to the right pane", () => {
    const inProject = policy(4, 1, true);
    const one = run(defaultLayout(), inProject, open("coordinator"));
    const next = run(one, inProject, open("other"));
    expect(center(next)).toEqual(["coordinator"]);
    expect(side(next)).toEqual(["other"]);
    expect(next.panes.rightPane.active).toBe("other");
    expect(next.locations.rightPane.visible).toBe(true);
});

test("@core in a project the center still opens tabs up to the project limit", () => {
    const inProject = policy(4, 2, true);
    const state = run(defaultLayout(), inProject, open("t1"), open("t2"), open("t3"));
    expect(center(state)).toEqual(["t1", "t2"]);
    expect(side(state)).toEqual(["t3"]);
});

test("@core in a project Settings, which cannot sit in the right pane, takes the center tab's place", () => {
    const inProject = policy(4, 1, true);
    const state = run(defaultLayout(), inProject, open("coordinator"), open("s", SETTINGS_PANE_KIND));
    expect(center(state)).toEqual(["s"]);
    expect(side(state)).toEqual([]);
});

test("@core a container's own tab limit still refuses, full center or not", () => {
    const state = run(defaultLayout(), policy(1), open("o1", "c.once"));
    expect(run(state, policy(1), open("o2", "c.once"))).toBe(state);
});

test("@core a right pane open is not changed by the center policy", () => {
    const state = run(defaultLayout(), policy(1), open("t1"), { type: "openTab", area: "rightPane", container: "c.a", tab: "r1" });
    expect(center(state)).toEqual(["t1"]);
    expect(side(state)).toEqual(["r1"]);
});

test("@core restoring a closed tab into a full center reuses a tab, and into a project's center lands in the right pane", () => {
    const full = run(defaultLayout(), policy(2), open("t1"), open("t2"), activate("t2"));
    const closedTab = { id: "old", container: "c.a" };
    const reused = run(full, policy(2), { type: "restoreTab", tab: closedTab, area: "center", index: 0 });
    expect(center(reused)[0]).toBe("old");
    expect(center(reused)).toHaveLength(2);
    const project = policy(2, 1, true);
    const routed = run(run(defaultLayout(), project, open("t1")), project, { type: "restoreTab", tab: closedTab, area: "center", index: 0 });
    expect(center(routed)).toEqual(["t1"]);
    expect(side(routed)).toEqual(["old"]);
});

test("@core moving a tab into a full center swaps out its least recently used tab", () => {
    const state = run(defaultLayout(), policy(2), open("t1"), open("t2"), activate("t2"),
        { type: "openTab", area: "rightPane", container: "c.a", tab: "r1" });
    const next = run(state, policy(2), { type: "moveTabToPane", tab: "r1", area: "center" });
    expect(center(next)).toContain("r1");
    expect(center(next)).toContain("t2");
    expect(center(next)).not.toContain("t1");
    expect(side(next)).toEqual(["t1"]);
});

test("@core moving a tab into a project's full center changes nothing", () => {
    const project = policy(4, 1, true);
    const state = run(defaultLayout(), project, open("t1"), { type: "openTab", area: "rightPane", container: "c.a", tab: "r1" });
    expect(run(state, project, { type: "moveTabToPane", tab: "r1", area: "center" })).toBe(state);
});

test("@core the least recent tab ranks unseen tabs oldest and never offers the shown tab while others exist", () => {
    const state = run(defaultLayout(), policy(8), open("t1"), open("t2"), open("t3"));
    expect(leastRecentCenterTab(state)?.id).toBe("t1");
    expect(leastRecentCenterTab(state, (tab) => tab.id !== "t1")?.id).toBe("t2");
    const single = run(defaultLayout(), policy(8), open("only"));
    expect(leastRecentCenterTab(single)?.id).toBe("only");
    expect(leastRecentCenterTab(defaultLayout())).toBeUndefined();
});

test("@core placement stays in the center below the limit and without a policy", () => {
    const state = run(defaultLayout(), policy(3), open("t1"));
    expect(centerPlacement(state, registry(policy(3)), { container: "c.a" })).toEqual({ area: "center" });
    expect(centerPlacement(state, registry(undefined), { container: "c.a" })).toEqual({ area: "center" });
});

test("@core a saved center over the limit keeps the shown tab and the most recent others in saved order", () => {
    const state = run(defaultLayout(), policy(8), open("t1"), open("t2"), open("t3"), open("t4"), open("t5"), activate("t2"), activate("t4"));
    // Most recent first: t4, t2, t5, t3, t1.
    const trimmed = trimCenterTabs(state, 3);
    expect(center(trimmed)).toEqual(["t2", "t4", "t5"]);
    expect(trimmed.panes.center.active).toBe("t4");
    expect(trimmed.recentTabs).toEqual(["t4", "t2", "t5"]);
    expect(trimCenterTabs(state, 5)).toBe(state);
    expect(center(trimCenterTabs(state, 1))).toEqual(["t4"]);
});

test("@core trimming a saved center keeps the shown tab even when it was never recent", () => {
    const base = run(defaultLayout(), policy(8), open("t1"), open("t2"), open("t3"));
    const state: LayoutState = { ...base, recentTabs: ["t3", "t2"], panes: { ...base.panes, center: { ...base.panes.center, active: "t1" } } };
    expect(center(trimCenterTabs(state, 2))).toEqual(["t1", "t3"]);
});

test("@core the resolved layout reports the center limit and policy", () => {
    expect(resolveLayout(defaultLayout(), registry(undefined)).centerLimit).toBe(MAX_TABS);
    const resolved = resolveLayout(defaultLayout(), registry(policy(4, 1, true)));
    expect(resolved.centerLimit).toBe(1);
    expect(resolved.centerTabs?.inProject).toBe(true);
});

test("@core addedTab finds the new tab in whichever pane took it", () => {
    const project = policy(4, 1, true);
    const before = run(defaultLayout(), project, open("t1"));
    const after = run(before, project, open("t2"));
    expect(addedTab(before, after)).toMatchObject({ area: "rightPane", tab: { id: "t2" } });
    expect(addedTab(after, after)).toBeUndefined();
});

test("@core an open outside a project trims a center that a larger project limit left above its limit", () => {
    const inProject = policy(2, 3, true);
    const outside = policy(2, 3, false);
    const state = run(defaultLayout(), inProject, open("t1"), open("t2"), open("t3"));
    expect(center(state)).toEqual(["t1", "t2", "t3"]);
    const next = run(state, outside, open("t4"));
    expect(center(next)).toEqual(["t4", "t3"]);
    expect(next.panes.center.active).toBe("t4");
    expect(next.recentTabs).toEqual(["t4", "t3"]);
});

test("@core a background open outside a project keeps the new tab when it trims the center", () => {
    const state = run(defaultLayout(), policy(2, 3, true), open("t1"), open("t2"), open("t3"));
    const next = run(state, policy(2, 3), { type: "openTab", area: "center", container: "c.a", tab: "t4", background: true });
    expect(center(next)).toHaveLength(2);
    expect(center(next)).toContain("t4");
    expect(next.panes.center.active).toBe("t3");
});

test("@core a move into the center trims it to the limit too", () => {
    const state = run(defaultLayout(), policy(2, 3, true), open("t1"), open("t2"), open("t3"),
        { type: "openTab", area: "rightPane", container: "c.a", tab: "r1" });
    const next = run(state, policy(2, 3), { type: "moveTabToPane", tab: "r1", area: "center" });
    expect(center(next)).toHaveLength(2);
    expect(center(next)).toContain("r1");
});

test("@core the recency order is saved with the layout and read back", () => {
    const state = run(defaultLayout(), policy(8), open("t1"), open("t2"), open("t3"), activate("t1"));
    expect(state.recentTabs).toEqual(["t1", "t3", "t2"]);
    const loaded = parseLayout(JSON.parse(JSON.stringify(forSave(state, () => false))));
    expect(loaded?.recentTabs).toEqual(["t1", "t3", "t2"]);
});

const savedSession = { kind: "session" as const, agentId: "crow", title: "Crow", chat: false };

test("@core a saved chat tab that restore discards does not take a center slot", () => {
    chatTabs.reset();
    try {
        const base = run(defaultLayout(), policy(8), open("f1"), open("f2"), open("gone", CORE_CONTAINERS.chat), activate("gone"), activate("f1"), activate("f2"));
        // "gone" has no saved session and is not a restorable session tab, so restore drops it.
        const saved: LayoutState = { ...base, recentTabs: ["gone", "f1", "f2"] };
        const layout = restoreSavedLayout(saved, 2);
        expect(center(layout)).toEqual(["f1", "f2"]);
        expect(layout.panes.center.active).toBe("f2");
    } finally {
        chatTabs.reset();
    }
});

test("@core a restored chat tab that the limit cuts gives its chat entry back", () => {
    chatTabs.reset();
    try {
        const base = run(defaultLayout(), policy(8), open("f1"), open("keep", CORE_CONTAINERS.chat), open("f2"));
        const tabs = base.panes.center.tabs.map((tab) => tab.id === "keep" ? { ...tab, session: savedSession } : tab);
        const saved: LayoutState = { ...base, recentTabs: ["f2", "f1", "keep"], panes: { ...base.panes, center: { ...base.panes.center, tabs } } };
        const layout = restoreSavedLayout(saved, 2);
        expect(center(layout)).toEqual(["f1", "f2"]);
        expect(chatTabs.get("keep")).toBeUndefined();
        const roomy = restoreSavedLayout(saved, 3);
        expect(center(roomy)).toEqual(["f1", "keep", "f2"]);
        expect(chatTabs.get("keep")?.agentId).toBe("crow");
    } finally {
        chatTabs.reset();
    }
});
