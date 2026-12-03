import { afterEach, beforeEach, expect, test } from "bun:test";

import { syncChatTabs } from "../../clients/ui/src/chat/ChatSync.tsx";
import { sessionRouteOf } from "../../clients/ui/src/chat/route.ts";
import { chatTabs, type ChatSeed } from "../../clients/ui/src/chat/store.ts";
import { CHAT_PANE_LIMIT, chatPane } from "../../clients/ui/src/protocol/panes.ts";

const seed = (agentId: string, kind: ChatSeed["kind"] = "session"): ChatSeed => ({
    kind, agentId, title: "Crow", folder: undefined, chat: true,
});

beforeEach(() => chatTabs.reset());
afterEach(() => chatTabs.reset());

test("@core center allocation is stable, bounded and reuses released panes", () => {
    const first = chatTabs.addCenter("center", seed("crow-1"));
    expect(first?.pane).toBe("main");
    expect(chatTabs.addCenter("center", seed("crow-2"))).toBe(first);
    expect(chatTabs.add("center", seed("crow-3"))).toBe(first);
    for (let slot = 0; slot < CHAT_PANE_LIMIT; slot += 1) {
        expect(chatTabs.addCenter(`center.${slot}`, seed(`crow-${slot}`))?.pane).toBe(chatPane(slot));
    }
    expect(chatTabs.addCenter("overflow", seed("crow-overflow"))).toBeUndefined();
    expect(chatTabs.add("overflow", seed("crow-overflow"))).toBeUndefined();
    chatTabs.drop(["center.4"]);
    expect(chatTabs.add("new", seed("crow-new", "help"))?.pane).toBe(chatPane(4));
    chatTabs.drop(["center"]);
    expect(chatTabs.addCenter("replacement", seed("crow-replacement"))?.pane).toBe("main");
});

test("@core center allocation releases unplaced entries without disturbing placed chats", () => {
    chatTabs.addCenter("old-center", seed("crow-old"));
    const kept = chatTabs.add("right", seed("crow-right", "help"));
    chatTabs.add("closed", seed("crow-closed", "help"));
    const next = chatTabs.addCenter("center", seed("crow-new"), new Set(["center", "right"]));
    expect(next?.pane).toBe("main");
    expect(chatTabs.get("old-center")).toBeUndefined();
    expect(chatTabs.get("closed")).toBeUndefined();
    expect(chatTabs.get("right")).toBe(kept);

    chatTabs.drop(["center"]);
    const moved = chatTabs.addCenter("moved", seed("crow-moved"));
    chatTabs.add("closed", seed("crow-closed", "help"));
    const other = chatTabs.addCenter("other", seed("crow-other"), new Set(["moved", "right", "other"]));
    expect(moved?.pane).toBe("main");
    expect(other?.pane).toBe(chatPane(1));
    expect(chatTabs.get("right")).toBe(kept);
    expect(chatTabs.get("closed")).toBeUndefined();
});

test("Chat routes retain the entry's optional workspace and chat flag", () => {
    const initial = chatTabs.addCenter("center", seed("crow-1"))!;
    expect(sessionRouteOf(initial)).toEqual({ kind: "session", agentId: "crow-1", title: "Crow", chat: true });
    const workspace = chatTabs.add("workspace", { ...seed("crow-2"), folder: "/nest", chat: false })!;
    expect(sessionRouteOf(workspace)).toEqual({ kind: "session", agentId: "crow-2", title: "Crow", workspace: "/nest" });
});

test("@core placement cleanup preserves center and closes only hidden right sidekicks", () => {
    const promoted = chatTabs.add("promoted", seed("crow-promoted", "sidekick"));
    const hidden = chatTabs.add("hidden", seed("crow-hidden", "sidekick"));
    const help = chatTabs.add("help", seed("crow-help", "help"));
    chatTabs.addCenter("gone", seed("crow-gone"));
    const closed: string[] = [];
    syncChatTabs(["hidden", "help"], "promoted", false, (tab) => closed.push(tab));
    expect(closed).toEqual(["hidden"]);
    expect(chatTabs.get("promoted")).toBe(promoted);
    expect(chatTabs.get("hidden")).toBeUndefined();
    expect(chatTabs.get("help")).toBe(help);
    expect(chatTabs.get("gone")).toBeUndefined();
    expect(hidden?.pane).not.toBe(promoted?.pane);
    syncChatTabs(["promoted", "help"], undefined, true, () => { throw new Error("unexpected close"); });
    expect(chatTabs.get("promoted")).toBe(promoted);
});

test("cleanup does not drop a replacement installed during close", () => {
    chatTabs.add("side", seed("crow-old", "sidekick"));
    syncChatTabs(["side"], undefined, false, (tab) => {
        chatTabs.drop([tab]);
        chatTabs.add(tab, seed("crow-new", "help"));
    });
    expect(chatTabs.get("side")?.agentId).toBe("crow-new");
});
