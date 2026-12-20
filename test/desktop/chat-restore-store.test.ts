import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { LayoutStore } from "../../clients/desktop/src/layout-store.ts";
import { chatTabs, restoreChatTabs, type ChatSeed } from "../../clients/ui/src/chat/store.ts";
import { defaultLayout, type LayoutState } from "../../clients/ui/src/layout/model.ts";
import { reduceLayout } from "../../clients/ui/src/layout/reducer.ts";
import { resolveLayout } from "../../clients/ui/src/layout/resolve.ts";
import { forSave } from "../../clients/ui/src/layout/saved.ts";
import { currentRoute, type SessionRoute } from "../../clients/ui/src/pages/routes.ts";
import { ContributionRegistry } from "../../clients/ui/src/registry/contributions.ts";
import { registerCoreContributions } from "../../clients/ui/src/registry/core.ts";
import { moveToCenter, moveToSide } from "../../clients/ui/src/workbench/content-moves.ts";
import { canDropInLocation, type DragPayload } from "../../clients/ui/src/workbench/drag.tsx";
import { initialWorkbenchState, reduceWorkbench, storedWorkbenchSession } from "../../clients/ui/src/workbench/state.ts";

const directories: string[] = [];
const contributions = new ContributionRegistry();
registerCoreContributions(contributions);
const registry = contributions.snapshot();
const transient = (container: string): boolean => contributions.keepsTabsOut(container);
const session: SessionRoute = { kind: "session", agentId: "crow-session", title: "Crow map", workspace: "/crow", chat: false };
const seed: ChatSeed = { kind: "session", agentId: session.agentId, title: session.title, folder: session.workspace, chat: false };

function store(): { readonly path: string; readonly file: LayoutStore } {
    const directory = mkdtempSync(join(tmpdir(), "vera-chat-restore-"));
    directories.push(directory);
    const path = join(directory, "layout.json");
    return { path, file: new LayoutStore(path) };
}

function layout(tabs: LayoutState["panes"]["rightPane"]["tabs"], active: string): LayoutState {
    const base = defaultLayout();
    return {
        ...base,
        panes: { ...base.panes, rightPane: { tabs, active } },
        recentTabs: [active, ...tabs.map((tab) => tab.id).filter((id) => id !== active)],
        locations: { ...base.locations, rightPane: { visible: true, size: 440 } },
    };
}

afterEach(() => {
    chatTabs.reset();
    for (const directory of directories.splice(0)) rmSync(directory, { recursive: true, force: true });
});

test("@core a restored right session and matching old center session both survive migration", () => {
    const { file, path } = store();
    const original = layout([{ id: "moved", container: "core.chat", restoreSession: true }], "moved");
    expect(chatTabs.addCenter("moved", seed)?.pane).toBeUndefined();
    expect(file.save(forSave(original, transient, chatTabs.snapshot()))).toBe(true);
    expect(JSON.parse(readFileSync(path, "utf8")).panes.rightPane.tabs).toEqual([{
        id: "moved", container: "core.chat", restoreSession: true,
        session: { kind: "session", agentId: "crow-session", title: "Crow map", folder: "/crow", chat: false },
    }]);
    chatTabs.reset();
    const loaded = new LayoutStore(path).load()!;
    const restoredLayout = restoreChatTabs(loaded);
    expect(chatTabs.get("moved")).toEqual(seed);
    const restored = initialWorkbenchState(restoredLayout, session, registry, chatTabs.snapshot());
    expect(currentRoute(restored.router)).toEqual(session);
    const centerTab = restored.layout.panes.center.active!;
    expect(restored.layout.panes.center.tabs.map((tab) => tab.id)).toEqual([centerTab]);
    expect(restored.layout.panes.rightPane.active).toBe("moved");
    const reopened = reduceWorkbench(restored, { type: "router", action: { type: "navigate", route: session } }, registry, chatTabs.snapshot());
    expect(currentRoute(reopened.router)).toEqual(session);
    expect(reopened.focus).toEqual({ tab: centerTab });
    const move = moveToCenter(reopened, resolveLayout(reopened.layout, registry), "moved");
    expect(move).toBeDefined();
    const centered = reduceWorkbench(reopened, move!, registry, chatTabs.snapshot());
    expect(centered.layout.panes.center.tabs.find((tab) => tab.id === "moved")?.restoreSession).toBe(true);
    expect(centered.layout.panes.rightPane.tabs.some((tab) => tab.id === centerTab)).toBe(true);
    expect(JSON.parse(storedWorkbenchSession(centered)!)).toEqual({
        kind: "session", agentId: "crow-session", title: "Crow map", workspace: "/crow",
    });
});

test("@core saved Chat placement outside the right pane is repaired without losing other layout state", () => {
    for (const misplaced of ["sidebar", "panel"] as const) {
        chatTabs.reset();
        const { path, file } = store();
        const base = defaultLayout();
        const saved: LayoutState = {
            ...base,
            locations: {
                ...base.locations,
                [misplaced]: { ...base.locations[misplaced], visible: true, active: "core.chat" },
                rightPane: { ...base.locations.rightPane, visible: false },
            },
            containerLocation: { "core.chat": misplaced, "core.files": "panel" },
            containerOrder: { ...base.containerOrder, [misplaced]: ["core.chat", "core.sessions", "kept.container"] },
            panes: { ...base.panes, rightPane: { active: "saved-chat", tabs: [{
                id: "saved-chat", container: "core.chat",
                session: { kind: "session", agentId: "other-session", title: "Other", chat: true },
            }, { id: "plan", container: "core.plan" }] } },
            recentTabs: ["saved-chat", "plan"],
            tabSeq: 14,
        };
        writeFileSync(path, JSON.stringify(saved));
        const loaded = file.load()!;
        expect(loaded.containerLocation).toEqual({ "core.files": "panel" });
        expect(loaded.containerOrder[misplaced]).toEqual(["core.sessions", "kept.container"]);
        expect(loaded.locations[misplaced].active).toBeUndefined();
        expect(loaded.locations[misplaced].visible).toBe(true);
        expect(loaded.locations.rightPane).toEqual(saved.locations.rightPane);
        expect(loaded.panes.rightPane).toEqual(saved.panes.rightPane);
        expect(loaded.recentTabs).toEqual(saved.recentTabs);
        expect(loaded.tabSeq).toBe(14);
        const resolved = resolveLayout(loaded, registry);
        expect(resolved.locations[misplaced].containers.some((container) => container.id === "core.chat")).toBe(false);
        expect(resolved.locations.rightPane.all.find((container) => container.id === "core.chat")?.location).toBe("rightPane");
        if (misplaced === "sidebar") expect(resolved.locations.sidebar.active?.id).toBe("core.sessions");

        const restored = restoreChatTabs(loaded);
        expect(chatTabs.get("saved-chat")?.agentId).toBe("other-session");
        const state = initialWorkbenchState(restored, session, registry, chatTabs.snapshot());
        const action = moveToSide(state, resolveLayout(state.layout, registry));
        expect(action).toBeDefined();
        const moved = reduceWorkbench(state, action!, registry, chatTabs.snapshot());
        expect(moved).not.toBe(state);
        expect(moved.layout.panes.center.tabs).toEqual([]);
        expect(moved.layout.panes.rightPane.tabs.map((tab) => tab.id)).toEqual(["saved-chat", "plan", state.layout.panes.center.active!]);
        expect(moved.layout.panes.rightPane.active).toBe(state.layout.panes.center.active);
        expect(moved.layout.locations.rightPane.visible).toBe(true);

        expect(file.save(forSave(restored, transient, chatTabs.snapshot()))).toBe(true);
        const written = JSON.parse(readFileSync(path, "utf8"));
        expect(written.containerLocation).toEqual({ "core.files": "panel" });
        expect(written.containerOrder[misplaced]).toEqual(["core.sessions", "kept.container"]);
        expect(new LayoutStore(path).load()).toEqual(restored);
    }
});

test("@core Chat container and view cannot move out of the right pane", () => {
    const first = reduceLayout(defaultLayout(), { type: "openTab", container: "core.chat", tab: "first" }, registry);
    const state = reduceLayout(first, { type: "openTab", container: "core.chat", tab: "second" }, registry);
    for (const location of ["sidebar", "panel"] as const) {
        expect(reduceLayout(state, { type: "moveContainer", container: "core.chat", location }, registry)).toBe(state);
        expect(reduceLayout(state, { type: "moveView", view: "core.chat", to: { location } }, registry)).toBe(state);
        const payloads: DragPayload[] = [
            { kind: "container", id: "core.chat" },
            { kind: "view", id: "core.chat" },
            { kind: "item", type: "pane.tab", id: "second" },
        ];
        for (const payload of payloads) {
            expect(canDropInLocation(payload, location)).toBe(false);
            expect(canDropInLocation(payload, "rightPane")).toBe(payload.kind !== "item");
        }
    }
    expect(reduceLayout(state, { type: "moveView", view: "core.chat", to: { container: "core.sessions" } }, registry)).toBe(state);
    const placed = reduceLayout(state, { type: "moveContainer", container: "core.chat", location: "rightPane" }, registry);
    expect(placed.panes.rightPane.tabs.map((tab) => tab.id)).toEqual(["first", "second"]);
    const reordered = reduceLayout(placed, { type: "moveTab", tab: "second", index: 0 }, registry);
    expect(reordered.panes.rightPane.tabs.map((tab) => tab.id)).toEqual(["second", "first"]);
    const files = reduceLayout(reordered, { type: "moveContainer", container: "core.files", location: "sidebar" }, registry);
    expect(resolveLayout(files, registry).containers.find((container) => container.id === "core.files")?.location).toBe("sidebar");
    expect(canDropInLocation({ kind: "container", id: "core.files" }, "sidebar")).toBe(true);
});

test("@core old layouts and saved sidekicks drop only unrestorable Chat tabs on startup", () => {
    const { file, path } = store();
    const before = layout([
        { id: "files", container: "core.files" },
        { id: "old-chat", container: "core.chat" },
        { id: "sidekick", container: "core.chat" },
        { id: "plan", container: "core.plan" },
    ], "sidekick");
    const malformedSidekick = {
        ...before,
        panes: { ...before.panes, rightPane: { ...before.panes.rightPane, tabs: before.panes.rightPane.tabs.map((tab) => tab.id !== "sidekick" ? tab : {
            ...tab, session: { kind: "sidekick", agentId: "crow-btw", title: "BTW", chat: true },
        }) } },
    };
    writeFileSync(path, JSON.stringify(malformedSidekick));
    const loaded = file.load()!;
    expect(loaded.panes.rightPane.tabs).toEqual(before.panes.rightPane.tabs);
    chatTabs.add("sidekick", { kind: "sidekick", agentId: "crow-btw", title: "BTW", folder: undefined, chat: true, primary: "crow-parent" });
    const restored = restoreChatTabs(loaded);
    expect(restored.panes.rightPane.tabs).toEqual([before.panes.rightPane.tabs[0]!, before.panes.rightPane.tabs[3]!]);
    expect(restored.panes.rightPane.active).toBe("plan");
    expect(restored.recentTabs).toEqual(["files", "plan"]);
    expect(chatTabs.snapshot().size).toBe(0);
    expect(restored.locations.sidebar).toEqual(before.locations.sidebar);
});

test("@core confirmed Help sessions and sidekicks persist, never a missing Chat entry", () => {
    const { file, path } = store();
    const original = layout([
        { id: "help", container: "core.chat" },
        { id: "btw", container: "core.chat" },
        { id: "empty", container: "core.chat" },
        { id: "files", container: "core.files" },
    ], "help");
    chatTabs.add("help", { kind: "help", agentId: "crow-help", title: "Help", folder: undefined, chat: true });
    chatTabs.add("btw", { kind: "sidekick", agentId: "crow-btw", title: "BTW", folder: undefined, chat: true, primary: "crow-session" });
    expect(file.save(forSave(original, transient, chatTabs.snapshot()))).toBe(true);
    expect(new LayoutStore(path).load()!.panes.rightPane.tabs.map((tab) => tab.id)).toEqual(["btw", "files"]);
    chatTabs.confirmHelp("help", "not-the-help-session");
    expect(chatTabs.get("help")?.helpConfirmed).toBeUndefined();
    chatTabs.confirmHelp("help", "crow-help");
    expect(file.save(forSave(original, transient, chatTabs.snapshot()))).toBe(true);
    chatTabs.reset();
    const restored = restoreChatTabs(new LayoutStore(path).load()!);
    expect(restored.panes.rightPane.tabs.map((tab) => tab.id)).toEqual(["help", "btw", "files"]);
    expect(chatTabs.get("btw")).toMatchObject({ kind: "sidekick", agentId: "crow-btw", primary: "crow-session" });
    expect(chatTabs.get("btw")?.pane).toBeDefined();
    expect(chatTabs.get("help")).toEqual({
        kind: "help", agentId: "crow-help", title: "Help", folder: undefined, chat: true,
        helpConfirmed: true,
    });
});

test("malformed Chat metadata is dropped without damaging other saved tabs", () => {
    const { file, path } = store();
    const base = layout([{ id: "chat", container: "core.chat" }, { id: "files", container: "core.files" }], "chat");
    for (const metadata of [
        {}, { kind: "session", agentId: "", title: "Crow", chat: true },
        { kind: "session", agentId: "crow", title: 3, chat: true },
        { kind: "session", agentId: "crow", title: "Crow", chat: "yes" },
        { kind: "session", agentId: "crow", title: "Crow", folder: 3, chat: true },
        { kind: "sidekick", agentId: "crow", title: "Crow", chat: true },
    ]) {
        writeFileSync(path, JSON.stringify({ ...base, panes: { ...base.panes, rightPane: { ...base.panes.rightPane, tabs: [{ ...base.panes.rightPane.tabs[0], session: metadata }, base.panes.rightPane.tabs[1]] } } }));
        const restored = restoreChatTabs(file.load()!);
        expect(restored.panes.rightPane.tabs).toEqual([base.panes.rightPane.tabs[1]!]);
        expect(restored.panes.rightPane.active).toBe("files");
    }
});

test("duplicate saved sessions retain every tab without reserving watch panes", () => {
    const { file, path } = store();
    const base = layout([
        { id: "first", container: "core.chat" },
        { id: "other", container: "core.chat" },
        { id: "active", container: "core.chat" },
    ], "active");
    const savedSession = { kind: "session", agentId: "crow-a", title: "Crow A", chat: true };
    writeFileSync(path, JSON.stringify({ ...base, panes: { ...base.panes, rightPane: { ...base.panes.rightPane, tabs: [
        { ...base.panes.rightPane.tabs[0], session: savedSession },
        { ...base.panes.rightPane.tabs[1], session: { ...savedSession, agentId: "crow-b" } },
        { ...base.panes.rightPane.tabs[2], session: savedSession },
    ] } } }));
    const restored = restoreChatTabs(file.load()!);
    expect(restored.panes.rightPane.tabs.map((tab) => tab.id)).toEqual(["first", "other", "active"]);
    expect(restored.panes.rightPane.active).toBe("active");
    expect([chatTabs.get("first")?.pane, chatTabs.get("other")?.pane, chatTabs.get("active")?.pane]).toEqual([undefined, undefined, undefined]);
    expect(chatTabs.get("first")?.agentId).toBe("crow-a");
    expect(chatTabs.get("active")?.agentId).toBe("crow-a");
});
