import { afterEach, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { LayoutStore, layoutPath } from "../../clients/desktop/src/layout-store.ts";
import { chatTabs, restoreChatTabs } from "../../clients/ui/src/chat/store.ts";
import { defaultLayout } from "../../clients/ui/src/layout/model.ts";
import { forSave } from "../../clients/ui/src/layout/saved.ts";

const homes: string[] = [];
afterEach(() => {
    chatTabs.reset();
    for (const home of homes.splice(0)) rmSync(home, { recursive: true, force: true });
});

function storeForTest(): LayoutStore {
    const home = mkdtempSync(join(tmpdir(), "vera-chat-restore-"));
    homes.push(home);
    const path = layoutPath(home);
    mkdirSync(dirname(path), { recursive: true });
    return new LayoutStore(path);
}

function chat(id: string, agentId = id) {
    return { id, container: "core.chat", session: { kind: "session" as const, agentId, title: id, chat: true } };
}

test("@core restores inactive center and right chats from a real store", () => {
    const store = storeForTest();
    const layout = { ...defaultLayout(), panes: {
        center: { tabs: [chat("center"), { id: "page", container: "core.plan" }], active: "page" },
        rightPane: { tabs: [chat("right")], active: "right" },
    } };
    expect(store.save(layout)).toBe(true);
    const restored = restoreChatTabs(store.load()!);
    expect(restored.panes).toEqual(layout.panes);
    expect(chatTabs.get("center")?.agentId).toBe("center");
    expect(chatTabs.get("right")?.agentId).toBe("right");
    expect(store.save(forSave(restored, () => false, chatTabs.snapshot()))).toBe(true);
    expect(store.load()?.panes).toEqual(layout.panes);
});

test("@core malformed metadata drops unavailable chats and selects a neighbor", () => {
    const store = storeForTest();
    const layout = { ...defaultLayout(), panes: {
        center: { tabs: [{ ...chat("bad"), session: { kind: "session", agentId: "" } }, chat("good")], active: "bad" },
        rightPane: { tabs: [chat("right")], active: "right" },
    }, recentTabs: ["bad", "good", "right"] };
    expect(store.save(layout)).toBe(true);
    const restored = restoreChatTabs(store.load()!);
    expect(restored.panes.center).toEqual({ tabs: [chat("good")], active: "good" });
    expect(restored.recentTabs).toEqual(["good", "right"]);
    expect(chatTabs.get("bad")).toBeUndefined();
});

test("@core v1 center and six right chats survive migration and restore", () => {
    const home = mkdtempSync(join(tmpdir(), "vera-chat-v1-"));
    homes.push(home);
    const path = layoutPath(home);
    mkdirSync(dirname(path), { recursive: true });
    const right = Array.from({ length: 6 }, (_, i) => chat(`right${i}`));
    writeFileSync(path, JSON.stringify({ version: 1, center: chat("center"), tabs: right,
        locations: { rightPane: { active: "right3" } } }));
    const store = new LayoutStore(path);
    const restored = restoreChatTabs(store.load()!);
    expect(restored.panes.center).toEqual({ tabs: [chat("center")], active: "center" });
    expect(restored.panes.rightPane).toEqual({ tabs: right, active: "right3" });
    expect(chatTabs.snapshot().size).toBe(7);
    expect([...chatTabs.snapshot().values()].every((entry) => entry.pane === undefined)).toBe(true);
    expect(store.save(forSave(restored, () => false, chatTabs.snapshot()))).toBe(true);
    expect(store.load()?.panes).toEqual(restored.panes);
});

test("@core duplicate sessions retain their separate tabs and active selections", () => {
    const store = storeForTest();
    const layout = { ...defaultLayout(), panes: {
        center: { tabs: [chat("c1", "same"), chat("c2", "other")], active: "c2" },
        rightPane: { tabs: [chat("r1", "other"), chat("r2", "same")], active: "r2" },
    } };
    expect(store.save(layout)).toBe(true);
    const restored = restoreChatTabs(store.load()!);
    expect(restored.panes).toEqual(layout.panes);
    expect([...chatTabs.snapshot().keys()].sort()).toEqual(["c1", "c2", "r1", "r2"]);
});

test("@core v1 duplicate sessions survive migration, save and another restore", () => {
    const home = mkdtempSync(join(tmpdir(), "vera-chat-v1-duplicates-"));
    homes.push(home);
    const path = layoutPath(home);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, JSON.stringify({ version: 1, center: chat("center", "same"), tabs: [chat("right", "same")],
        locations: { rightPane: { active: "right" } } }));
    const store = new LayoutStore(path);
    const migrated = restoreChatTabs(store.load()!);
    expect(migrated.panes.center).toEqual({ tabs: [chat("center", "same")], active: "center" });
    expect(migrated.panes.rightPane).toEqual({ tabs: [chat("right", "same")], active: "right" });
    expect(store.save(forSave(migrated, () => false, chatTabs.snapshot()))).toBe(true);
    chatTabs.reset();
    const restored = restoreChatTabs(store.load()!);
    expect(restored.panes).toEqual(migrated.panes);
    expect([...chatTabs.snapshot().keys()].sort()).toEqual(["center", "right"]);
});
