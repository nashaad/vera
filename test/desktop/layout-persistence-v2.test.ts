import { afterEach, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { LayoutStore, layoutPath } from "../../clients/desktop/src/layout-store.ts";
import { defaultLayout, MAX_TABS } from "../../clients/ui/src/layout/model.ts";
import type { ChatEntry } from "../../clients/ui/src/chat/store.ts";
import { forSave, parseLayout } from "../../clients/ui/src/layout/saved.ts";
import { dropTabs, nextTabId } from "../../clients/ui/src/layout/tabs.ts";
import { canOpenContent } from "../../clients/ui/src/layout/content.ts";
import { ContributionRegistry } from "../../clients/ui/src/registry/contributions.ts";
import { registerCoreContributions } from "../../clients/ui/src/registry/core.ts";
import { initialWorkbenchState } from "../../clients/ui/src/workbench/state.ts";

const homes: string[] = [];
afterEach(() => {
    for (const home of homes.splice(0)) rmSync(home, { recursive: true, force: true });
});

function pathForTest(): string {
    const home = mkdtempSync(join(tmpdir(), "vera-layout-v2-"));
    homes.push(home);
    const path = layoutPath(home);
    mkdirSync(dirname(path), { recursive: true });
    return path;
}

const transient = (kind: string): boolean => kind === "core.browser" || kind === "page.generic";

test("@core a real store migrates sixteen v1 right tabs and a center tab before saving v2", () => {
    const path = pathForTest();
    const tabs = Array.from({ length: MAX_TABS }, (_, i) => ({ id: `tab.${i + 1}`, container: "core.plan" }));
    writeFileSync(path, JSON.stringify({
        version: 1,
        locations: { rightPane: { visible: true, size: 440, active: "tab.8" } },
        tabs,
        center: { id: "tab.22", container: "unknown.kind" },
        recentTabs: ["tab.22", "tab.8", "tab.1"],
        tabSeq: 30,
    }));
    const store = new LayoutStore(path);
    const loaded = store.load()!;
    expect(loaded.panes.center).toEqual({ tabs: [{ id: "tab.22", container: "unknown.kind" }], active: "tab.22" });
    expect(loaded.panes.rightPane).toEqual({ tabs, active: "tab.8" });
    expect(loaded.recentTabs).toEqual(["tab.22", "tab.8", "tab.1"]);
    expect(loaded.tabSeq).toBe(30);
    expect(store.save(forSave(loaded, transient))).toBe(true);
    expect(JSON.parse(readFileSync(path, "utf8")).version).toBe(2);
    expect(new LayoutStore(path).load()).toEqual(loaded);
});

test("@core legacy center session survives full shared Chat limits and a save before hydration", () => {
    const path = pathForTest();
    const tabs = Array.from({ length: 6 }, (_, i) => ({
        id: `tab.${i + 1}`, container: "core.chat",
        session: { kind: "session", agentId: `crow-${i}`, title: `Crow ${i}`, chat: false },
    }));
    writeFileSync(path, JSON.stringify({ version: 1, tabs, locations: { rightPane: { visible: true, size: 440, active: "tab.1" } } }));
    const store = new LayoutStore(path);
    const contributions = new ContributionRegistry();
    registerCoreContributions(contributions);
    const registry = contributions.snapshot();
    const session = { kind: "session" as const, agentId: "crow-0", title: "Old center", chat: false };
    const migrated = initialWorkbenchState(store.load()!, session, registry);
    expect(migrated.layout.panes.center.tabs).toHaveLength(1);
    expect(migrated.layout.panes.center.tabs[0]?.session?.agentId).toBe("crow-0");
    expect(migrated.layout.panes.rightPane.tabs).toHaveLength(6);
    expect(canOpenContent(migrated.layout, registry, "center", "core.chat")).toBe(false);
    expect(store.save(forSave(migrated.layout, transient))).toBe(true);
    const loaded = store.load()!;
    expect(loaded.panes.center.tabs[0]?.session?.agentId).toBe("crow-0");
    expect(loaded.panes.rightPane.tabs).toHaveLength(6);
});

test("@core save filters both areas and independently chooses a surviving neighbor", () => {
    const path = pathForTest();
    const layout = {
        ...defaultLayout(),
        panes: {
            center: { tabs: [
                { id: "c1", container: "core.files" },
                { id: "c2", container: "core.browser" },
                { id: "c3", container: "core.plan" },
            ], active: "c2" },
            rightPane: { tabs: [
                { id: "r1", container: "core.files" },
                { id: "r2", container: "page.generic" },
            ], active: "r2" },
        },
        recentTabs: ["c2", "r2", "c1", "r1", "c3"],
    };
    const store = new LayoutStore(path);
    expect(store.save(forSave(layout, transient))).toBe(true);
    const saved = new LayoutStore(path).load()!;
    expect(saved.panes.center).toEqual({ tabs: [layout.panes.center.tabs[0]!, layout.panes.center.tabs[2]!], active: "c3" });
    expect(saved.panes.rightPane).toEqual({ tabs: [layout.panes.rightPane.tabs[0]!], active: "r1" });
    expect(saved.recentTabs).toEqual(["c1", "r1", "c3"]);
});

test("chat metadata and help confirmation use the same policy in each pane", () => {
    const chat = (id: string) => ({ id, container: "core.chat" });
    const layout = { ...defaultLayout(), panes: {
        center: { tabs: [chat("session"), chat("unconfirmed")], active: "unconfirmed" },
        rightPane: { tabs: [chat("help"), chat("sidekick")], active: "sidekick" },
    } };
    const entry = { pane: "main" as const, agentId: "crow", title: "Crow", folder: undefined, chat: true };
    const entries = new Map<string, ChatEntry>([
        ["session", { ...entry, kind: "session" }],
        ["unconfirmed", { ...entry, kind: "help" }],
        ["help", { ...entry, kind: "help", helpConfirmed: true }],
        ["sidekick", { ...entry, kind: "sidekick" }],
    ]);
    const saved = forSave(layout, transient, entries);
    expect(saved.panes.center.active).toBe("session");
    expect(saved.panes.center.tabs[0]?.session?.kind).toBe("session");
    expect(saved.panes.rightPane.active).toBe("help");
    expect(saved.panes.rightPane.tabs[0]?.session?.kind).toBe("help");
    expect(saved.panes.center.tabs).toHaveLength(1);
    expect(saved.panes.rightPane.tabs).toHaveLength(1);
});

test("durable note items survive a real store in both panes", () => {
    const path = pathForTest();
    const note = (id: string) => ({ id, container: "page:/x/vera.notes/notes", item: { type: "notes.note", id: `note-${id}` } });
    const layout = { ...defaultLayout(), panes: {
        center: { tabs: [note("c1"), note("c2")], active: "c1" },
        rightPane: { tabs: [note("r1")], active: "r1" },
    } };
    const store = new LayoutStore(path);
    expect(store.save(forSave(layout, transient))).toBe(true);
    expect(new LayoutStore(path).load()?.panes).toEqual(layout.panes);
});

test("pre-tab migration reserves the center id", () => {
    const loaded = parseLayout({ version: 1, center: { id: "tab.1", container: "core.browser" }, locations: { rightPane: { active: "core.plan" } } })!;
    expect(loaded.panes.center.active).toBe("tab.1");
    expect(loaded.panes.rightPane).toEqual({ tabs: [{ id: "tab.2", container: "core.plan" }], active: "tab.2" });
});

test("v2 parsing bounds panes and rejects duplicate ids across them", () => {
    const tabs = Array.from({ length: MAX_TABS + 4 }, (_, i) => ({ id: `tab.${i + 1}`, container: "unknown" }));
    const parsed = parseLayout({ version: 2, panes: { center: { tabs }, rightPane: { tabs: [tabs[0], { id: "other", container: "unknown" }], active: "other" } } })!;
    expect(parsed.panes.center.tabs).toHaveLength(MAX_TABS);
    expect(parsed.panes.rightPane.tabs).toEqual([{ id: "other", container: "unknown" }]);
    expect(parsed.panes.rightPane.active).toBe("other");
});

test("tab helpers use both panes and preserve global recents", () => {
    const state = { ...defaultLayout(), panes: {
        center: { tabs: [{ id: "tab.1", container: "remove" }, { id: "tab.2", container: "keep" }], active: "tab.1" },
        rightPane: { tabs: [{ id: "tab.3", container: "keep" }, { id: "tab.4", container: "remove" }], active: "tab.4" },
    }, recentTabs: ["tab.4", "tab.3", "tab.1", "tab.2"] };
    expect(nextTabId(state)).toEqual({ id: "tab.5", seq: 5 });
    const result = dropTabs(state, (tab) => tab.container === "remove");
    expect(result.panes.center.active).toBe("tab.2");
    expect(result.panes.rightPane.active).toBe("tab.3");
    expect(result.recentTabs).toEqual(["tab.3", "tab.2"]);
});
