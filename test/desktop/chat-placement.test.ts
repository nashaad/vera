import { afterEach, beforeEach, expect, test } from "bun:test";

import { syncChatTabs } from "../../clients/ui/src/chat/ChatSync.tsx";
import { sessionRouteOf } from "../../clients/ui/src/chat/route.ts";
import { chatTabs, type ChatSeed } from "../../clients/ui/src/chat/store.ts";

const seed = (agentId: string, kind: ChatSeed["kind"] = "session"): ChatSeed => ({
    kind, agentId, title: "Crow", folder: undefined, chat: true,
});

beforeEach(() => chatTabs.reset());
afterEach(() => chatTabs.reset());

test("@core center tab identities remain stable without reserving watch panes", () => {
    const first = chatTabs.addCenter("center", seed("crow-1"));
    expect(first?.pane).toBeUndefined();
    expect(chatTabs.addCenter("center", seed("crow-2"))).toBe(first);
    expect(chatTabs.add("center", seed("crow-3"))).toBe(first);
    for (let slot = 0; slot < 20; slot += 1) {
        expect(chatTabs.addCenter(`center.${slot}`, seed(`crow-${slot}`))).toBeDefined();
    }
    expect(chatTabs.snapshot().size).toBe(21);
    chatTabs.drop(["center.4"]);
    expect(chatTabs.add("new", seed("crow-new", "help"))?.pane).toBeUndefined();
});

test("@core center allocation releases unplaced entries without disturbing placed chats", () => {
    chatTabs.addCenter("old-center", seed("crow-old"));
    const kept = chatTabs.add("right", seed("crow-right", "help"));
    chatTabs.add("closed", seed("crow-closed", "help"));
    const next = chatTabs.addCenter("center", seed("crow-new"), new Set(["center", "right"]));
    expect(next?.pane).toBeUndefined();
    expect(chatTabs.get("old-center")).toBeUndefined();
    expect(chatTabs.get("closed")).toBeUndefined();
    expect(chatTabs.get("right")).toBe(kept);

    chatTabs.drop(["center"]);
    const moved = chatTabs.addCenter("moved", seed("crow-moved"));
    chatTabs.add("closed", seed("crow-closed", "help"));
    const other = chatTabs.addCenter("other", seed("crow-other"), new Set(["moved", "right", "other"]));
    expect(moved?.pane).toBeUndefined();
    expect(other?.pane).toBeUndefined();
    expect(chatTabs.get("right")).toBe(kept);
    expect(chatTabs.get("closed")).toBeUndefined();
});

test("Chat routes retain the entry's optional workspace and chat flag", () => {
    const initial = chatTabs.addCenter("center", seed("crow-1"))!;
    expect(sessionRouteOf(initial)).toEqual({ kind: "session", agentId: "crow-1", title: "Crow", chat: true });
    const workspace = chatTabs.add("workspace", { ...seed("crow-2"), folder: "/nest", chat: false })!;
    expect(sessionRouteOf(workspace)).toEqual({ kind: "session", agentId: "crow-2", title: "Crow", workspace: "/nest" });
});

test("@core placement cleanup drops closed tabs and deletes only the side chats among them", () => {
    const side = chatTabs.add("side", seed("crow-side", "sidekick"));
    const help = chatTabs.add("help", seed("crow-help", "help"));
    chatTabs.addCenter("gone", seed("crow-gone"));
    const known = new Map<string, string>();
    const discarded: string[] = [];
    const discard = (agentId: string): void => { discarded.push(agentId); };
    syncChatTabs(["side", "help"], [], known, discard);
    expect(chatTabs.get("side")).toBe(side);
    expect(chatTabs.get("help")).toBe(help);
    expect(chatTabs.get("gone")).toBeUndefined();
    expect(discarded).toEqual([]);
    syncChatTabs(["help"], [], known, discard);
    expect(chatTabs.get("side")).toBeUndefined();
    expect(discarded).toEqual(["crow-side"]);
});

test("@core a side chat is deleted when its entry went before the tab's close was seen", () => {
    chatTabs.add("side", seed("crow-side", "sidekick"));
    const known = new Map<string, string>();
    const discarded: string[] = [];
    syncChatTabs([], ["side"], known, (agentId) => discarded.push(agentId));
    chatTabs.drop(["side"]);
    syncChatTabs([], [], known, (agentId) => discarded.push(agentId));
    expect(discarded).toEqual(["crow-side"]);
});
