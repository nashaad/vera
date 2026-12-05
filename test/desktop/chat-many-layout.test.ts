import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { LayoutStore } from "../../clients/desktop/src/layout-store.ts";
import { defaultLayout, MAX_TABS, type LayoutState } from "../../clients/ui/src/layout/model.ts";
import { reduceLayout } from "../../clients/ui/src/layout/reducer.ts";
import { canOpenTab, resolveLayout } from "../../clients/ui/src/layout/resolve.ts";
import { forSave, parseLayout } from "../../clients/ui/src/layout/saved.ts";
import { ContributionRegistry } from "../../clients/ui/src/registry/contributions.ts";
import { CORE_CONTAINERS, registerCoreContributions } from "../../clients/ui/src/registry/core.ts";

const registry = new ContributionRegistry();
registerCoreContributions(registry);
const snapshot = registry.snapshot();
const directories: string[] = [];

afterEach(() => {
    for (const directory of directories.splice(0)) rmSync(directory, { recursive: true, force: true });
});

test("@core twenty chat tabs open, move and restore from a real layout store", () => {
    let layout = reduceLayout(defaultLayout(), { type: "openTab", container: CORE_CONTAINERS.plan, tab: "plan" }, snapshot);
    for (let index = 0; index < 20; index += 1) {
        layout = reduceLayout(layout, { type: "openTab", container: CORE_CONTAINERS.chat, tab: `chat.${index}` }, snapshot);
    }
    expect(layout.panes.rightPane.tabs).toHaveLength(21);
    expect(canOpenTab(resolveLayout(layout, snapshot), CORE_CONTAINERS.chat)).toBe(true);
    expect(canOpenTab(resolveLayout(layout, snapshot), CORE_CONTAINERS.files)).toBe(false);
    expect(reduceLayout(layout, { type: "openTab", container: CORE_CONTAINERS.files }, snapshot)).toBe(layout);

    layout = reduceLayout(layout, { type: "openTab", area: "center", container: CORE_CONTAINERS.chat, tab: "center.chat" }, snapshot);
    layout = reduceLayout(layout, { type: "moveTabToPane", tab: "center.chat", area: "rightPane" }, snapshot);
    expect(layout.panes.rightPane.tabs).toHaveLength(22);
    layout = reduceLayout(layout, { type: "moveTab", tab: "plan", index: 99 }, snapshot);
    const pane = layout.panes.rightPane;
    layout = {
        ...layout,
        panes: { ...layout.panes, rightPane: { ...pane, tabs: pane.tabs.map((tab) => tab.container !== CORE_CONTAINERS.chat ? tab : {
            ...tab, session: { kind: "session", agentId: `agent-${tab.id}`, title: tab.id, chat: true },
        }) } },
    };

    const directory = mkdtempSync(join(tmpdir(), "vera-many-chat-layout-"));
    directories.push(directory);
    const store = new LayoutStore(join(directory, "layout.json"));
    expect(store.save(forSave(layout, () => false))).toBe(true);
    const restored = store.load()!;
    expect(restored.panes).toEqual(layout.panes);
    expect(restored.recentTabs).toEqual(layout.recentTabs);
    expect(restored.panes.rightPane.tabs.at(-1)?.id).toBe("plan");
    expect(restored.panes.rightPane.tabs.filter((tab) => tab.session !== undefined)).toHaveLength(21);
    const moved = reduceLayout(restored, { type: "moveTabToPane", tab: "chat.0", area: "center" }, snapshot);
    expect(moved.panes.center.tabs.map((tab) => tab.id)).toEqual(["chat.0"]);
    expect(moved.panes.rightPane.tabs).toHaveLength(21);
});

test("@core layout parsing retains chat tabs but caps malformed non-chat tab lists", () => {
    const base = defaultLayout();
    const chats = Array.from({ length: 20 }, (_, index) => ({ id: `chat.${index}`, container: CORE_CONTAINERS.chat }));
    const others = Array.from({ length: MAX_TABS + 1 }, (_, index) => ({ id: `other.${index}`, container: CORE_CONTAINERS.plan }));
    const layout: LayoutState = { ...base, panes: { ...base.panes, rightPane: { tabs: [...chats, ...others], active: "chat.19" } } };
    const parsed = parseLayout(layout)!;
    expect(parsed.panes.rightPane.tabs.filter((tab) => tab.container === CORE_CONTAINERS.chat)).toHaveLength(20);
    expect(parsed.panes.rightPane.tabs.filter((tab) => tab.container === CORE_CONTAINERS.plan)).toHaveLength(MAX_TABS);
    expect(parsed.panes.rightPane.active).toBe("chat.19");
});
