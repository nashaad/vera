import { afterEach, beforeEach, describe, expect, test } from "bun:test";

import { HELP_AGENT, HELP_TITLE, startHelpChat } from "../../clients/ui/src/chat/help.ts";
import { closeChatTab, openChatTab, showChatTab, type ChatTabHost } from "../../clients/ui/src/chat/open.ts";
import { chatTabs, type ChatSeed } from "../../clients/ui/src/chat/store.ts";
import { registerChatCommands, CHAT_COMMANDS } from "../../clients/ui/src/commands/chat-commands.ts";
import { CommandRegistry } from "../../clients/ui/src/commands/registry.ts";
import { defaultLayout, type LayoutState } from "../../clients/ui/src/layout/model.ts";
import { reduceLayout, type LayoutAction } from "../../clients/ui/src/layout/reducer.ts";
import { canOpenTab, resolveLayout, type ResolvedLayout } from "../../clients/ui/src/layout/resolve.ts";
import { currentToasts, dismissToast } from "../../clients/ui/src/overlays/toasts.ts";
import type { DesktopBridge } from "../../clients/ui/src/protocol/bridge.ts";
import { CHAT_PANE_LIMIT, chatPane, isSessionPane } from "../../clients/ui/src/protocol/panes.ts";
import { ContributionRegistry } from "../../clients/ui/src/registry/contributions.ts";
import { CORE_CONTAINERS, CORE_VIEWS, paneEntry, PANE_KINDS, registerCoreContributions } from "../../clients/ui/src/registry/core.ts";
import { takePendingAgent } from "../../clients/ui/src/session/pendingAgent.ts";

const contributions = new ContributionRegistry();
registerCoreContributions(contributions);
const snapshot = contributions.snapshot();

// A host over a real layout, so opening a tab runs the reducer the window runs.
function fakeHost(): { readonly host: ChatTabHost; readonly state: () => LayoutState; readonly actions: LayoutAction[] } {
    let state = defaultLayout();
    const actions: LayoutAction[] = [];
    const host: ChatTabHost = {
        get layout(): ResolvedLayout {
            return resolveLayout(state, snapshot);
        },
        dispatch: (action) => {
            actions.push(action);
            state = reduceLayout(state, action, snapshot);
        },
    };
    return { host, state: () => state, actions };
}

const seed = (agentId: string, extra: Partial<ChatSeed> = {}): ChatSeed => ({
    kind: "help",
    agentId,
    title: "Help",
    folder: undefined,
    chat: true,
    ...extra,
});

beforeEach(() => chatTabs.reset());
afterEach(() => {
    chatTabs.reset();
    for (const toast of currentToasts()) dismissToast(toast.id);
});

describe("session panes", () => {
    test("@core the shell serves the fixed panes and chat slots below the limit, and nothing else", () => {
        for (const pane of ["main", "subagent", "chat:0", `chat:${CHAT_PANE_LIMIT - 1}`]) expect(isSessionPane(pane)).toBe(true);
        for (const pane of [`chat:${CHAT_PANE_LIMIT}`, "chat:01", "chat:-1", "chat:", "chat:1e1", "chat:0 ", "chat", "side", "probe", "", 3, undefined, null]) {
            expect(isSessionPane(pane)).toBe(false);
        }
    });

});

describe("the Chat tab store", () => {
    test("@core ordinary tab identities do not reserve watch panes", () => {
        for (let index = 0; index < 20; index += 1) {
            expect(chatTabs.add(`tab.${index}`, seed(`crow-${index}`, { kind: "session" }))?.pane).toBeUndefined();
        }
        chatTabs.setResidents(new Map([["tab.0", "chat:0"], ["tab.1", "main"]]));
        expect(chatTabs.get("tab.0")?.pane).toBe("chat:0");
        expect(chatTabs.get("tab.1")?.pane).toBe("main");
        chatTabs.setResidents(new Map([["tab.1", "main"], ["tab.2", "chat:0"]]));
        expect(chatTabs.get("tab.0")?.pane).toBeUndefined();
        expect(chatTabs.get("tab.2")?.pane).toBe("chat:0");
        expect(chatTabs.snapshot().size).toBe(20);
    });

    test("@core sidekick slots stay separate from ordinary resident slots and are freed on close", () => {
        const side = (agentId: string): ChatSeed => seed(agentId, { kind: "sidekick", primary: "crow" });
        expect(chatTabs.add("tab.a", side("crow-1"))?.pane).toBe(chatPane(5));
        expect(chatTabs.add("tab.b", side("crow-2"))?.pane).toBe(chatPane(6));
        chatTabs.setResidents(new Map([["tab.a", "chat:0"]]));
        expect(chatTabs.get("tab.a")?.pane).toBe(chatPane(5));
        chatTabs.drop(["tab.a"]);
        expect(chatTabs.add("tab.c", side("crow-3"))?.pane).toBe(chatPane(5));
    });

    test("@core a retargeted tab keeps its pane and shows the other session", () => {
        const before = chatTabs.add("tab.a", seed("crow-1", { kind: "sidekick", primary: "crow-0" }));
        chatTabs.retarget("tab.a", "crow-9");
        expect(before).toBeDefined();
        expect(chatTabs.get("tab.a")).toEqual({ ...before!, agentId: "crow-9" });
        chatTabs.retarget("tab.gone", "crow-9");
        expect(chatTabs.get("tab.gone")).toBeUndefined();
    });

    test("@core a session's sidekick is found by the session it was branched from", () => {
        chatTabs.add("tab.help", seed("crow-1"));
        chatTabs.add("tab.side", seed("crow-2", { kind: "sidekick", primary: "crow-0" }));
        expect(chatTabs.sidekickOf("crow-0")?.tab).toBe("tab.side");
        expect(chatTabs.sidekickOf("crow-1")).toBeUndefined();
    });

    test("subscribers hear each change and stop hearing after they leave", () => {
        let heard = 0;
        const leave = chatTabs.subscribe(() => { heard += 1; });
        chatTabs.add("tab.a", seed("crow-1"));
        chatTabs.drop(["tab.a"]);
        chatTabs.drop(["tab.a"]);
        leave();
        chatTabs.add("tab.b", seed("crow-2"));
        expect(heard).toBe(2);
    });
});

describe("the Chat kind", () => {
    test("@core Chat is a right pane kind with a Help entry and no kind limit", () => {
        const chat = PANE_KINDS.find((kind) => kind.id === CORE_CONTAINERS.chat);
        expect(chat?.maxTabs).toBeUndefined();
        expect(chat?.transientTabs).toBe(true);
        expect(contributions.keepsTabsOut(CORE_CONTAINERS.chat)).toBe(true);
        expect(snapshot.views.find((view) => view.id === CORE_VIEWS.chat)?.container).toBe(CORE_CONTAINERS.chat);
        expect(snapshot.containers.find((container) => container.id === CORE_CONTAINERS.chat)?.location).toBe("rightPane");
    });

    test("@core tiles and the launcher show the Help entry for Chat and the kind's own title for the rest", () => {
        const fallback = { title: "Chat", icon: "chat" };
        expect(paneEntry(CORE_CONTAINERS.chat, fallback)).toEqual({ title: "Help", icon: "help", command: CHAT_COMMANDS.help });
        expect(paneEntry(CORE_CONTAINERS.plan, { title: "Plan", icon: "plan" })).toEqual({ title: "Plan", icon: "plan", command: undefined });
        expect(paneEntry("ext.unknown", { title: "Mine", icon: "view" }).command).toBeUndefined();
    });

    test("@core Chat tabs pass the pane limit without removing the limit for other kinds", () => {
        let layout = defaultLayout();
        for (let index = 0; index < 20; index += 1) {
            layout = reduceLayout(layout, { type: "openTab", container: CORE_CONTAINERS.chat }, snapshot);
        }
        const resolved = resolveLayout(layout, snapshot);
        expect(layout.panes.rightPane.tabs).toHaveLength(20);
        expect(canOpenTab(resolved, CORE_CONTAINERS.chat)).toBe(true);
        expect(canOpenTab(resolved, CORE_CONTAINERS.plan)).toBe(false);
        expect(reduceLayout(layout, { type: "openTab", container: CORE_CONTAINERS.plan }, snapshot)).toBe(layout);
    });

    test("@core opening a Chat tab shows the right pane on it, with the session already in the store", () => {
        const { host, state } = fakeHost();
        const tab = openChatTab(host, seed("crow-1"));
        expect(tab).toBeDefined();
        expect(chatTabs.get(tab ?? "")?.agentId).toBe("crow-1");
        expect(state().locations.rightPane.visible).toBe(true);
        expect(state().panes.rightPane.tabs.map((candidate) => candidate.id)).toEqual([tab ?? ""]);
    });

    test("@core opening a sidekick consumes its reserved pane", () => {
        const { host, state } = fakeHost();
        const reservation = chatTabs.reserveSidekick();
        expect(reservation).toBeDefined();
        const tab = openChatTab(host, seed("side", { kind: "sidekick", primary: "crow" }), "rightPane", reservation);
        expect(tab).toBeDefined();
        expect(chatTabs.get(tab!)?.pane).toBe(chatPane(5));
        expect(state().panes.rightPane.active).toBe(tab);
        chatTabs.releaseSidekick(reservation!);
        expect(chatTabs.add("another", seed("side-2", { kind: "sidekick", primary: "crow-2" }))?.pane).toBe(chatPane(6));
    });

    test("@core showing or closing a centered Chat uses its center rather than opening a right tab", () => {
        const { host, actions } = fakeHost();
        let focused = 0;
        const centered: ChatTabHost = { ...host, centerTab: "tab.center", focusCenter: () => { focused += 1; } };
        showChatTab(centered, "tab.center");
        closeChatTab(centered, "tab.center");
        expect(focused).toBe(1);
        expect(actions).toEqual([{ type: "activateTab", tab: "tab.center" }, { type: "closeTab", tab: "tab.center" }]);
        showChatTab(centered, "tab.right");
        closeChatTab(centered, "tab.right");
        expect(actions).toEqual([
            { type: "activateTab", tab: "tab.center" }, { type: "closeTab", tab: "tab.center" },
            { type: "activateTab", tab: "tab.right" }, { type: "closeTab", tab: "tab.right" },
        ]);
    });

    test("@core Chat opens past the old six-tab limit", () => {
        const { host } = fakeHost();
        for (let index = 0; index < 8; index += 1) expect(openChatTab(host, seed(`crow-${index}`))).toBeDefined();
        expect(chatTabs.snapshot().size).toBe(8);
    });
});

describe("Help", () => {
    function bridgeWith(createSession: unknown): DesktopBridge {
        return { createSession } as unknown as DesktopBridge;
    }

    test("@core a Help press opens the right pane on a new Chat tab holding a new Help chat", async () => {
        const { host, state } = fakeHost();
        let created = 0;
        const bridge = bridgeWith(async () => {
            created += 1;
            return { ok: true, agentId: `crow-${created}`, workspace: "/nest" };
        });
        await startHelpChat(bridge, () => host);
        await startHelpChat(bridge, () => host);

        const entries = [...chatTabs.snapshot().values()];
        expect(entries.map((entry) => entry.agentId)).toEqual(["crow-1", "crow-2"]);
        expect(entries.every((entry) => entry.kind === "help" && entry.title === HELP_TITLE && entry.chat)).toBe(true);
        expect(entries.every((entry) => entry.pane === undefined)).toBe(true);
        expect(state().panes.rightPane.tabs).toHaveLength(2);
        expect(state().locations.rightPane.visible).toBe(true);
        expect(takePendingAgent("crow-1")).toBe(HELP_AGENT);
        expect(takePendingAgent("crow-1")).toBeUndefined();
        expect(takePendingAgent("crow-2")).toBe(HELP_AGENT);
    });

    test("@core the switch to the Help agent is queued before the tab can attach", async () => {
        const { host } = fakeHost();
        const bridge = bridgeWith(async () => ({ ok: true, agentId: "crow-1", workspace: "" }));
        let queuedWhenOpened: string | undefined;
        const unsubscribe = chatTabs.subscribe(() => {
            queuedWhenOpened = takePendingAgent("crow-1");
        });
        await startHelpChat(bridge, () => host);
        unsubscribe();
        expect(queuedWhenOpened).toBe(HELP_AGENT);
    });

    test("@core Help opens past the old six-tab limit", async () => {
        const { host } = fakeHost();
        for (let index = 0; index < 6; index += 1) openChatTab(host, seed(`crow-${index}`));
        let created = 0;
        await startHelpChat(bridgeWith(async () => { created += 1; return { ok: true, agentId: "crow-x", workspace: "" }; }), () => host);
        expect(created).toBe(1);
        expect(chatTabs.snapshot().size).toBe(7);
    });

    test("@core a Help press that cannot create a chat opens nothing and says why", async () => {
        const { host } = fakeHost();
        await startHelpChat(bridgeWith(async () => ({ ok: false, reason: "The host is busy." })), () => host);
        await startHelpChat(bridgeWith(async () => { throw new Error("socket closed"); }), () => host);
        expect(chatTabs.snapshot().size).toBe(0);
        const texts = currentToasts().map((toast) => toast.text);
        expect(texts).toContain("The host is busy.");
        expect(texts).toContain("Vera could not start a Help chat.");
    });

    test("the Help command runs what the window gives it", () => {
        const registry = new CommandRegistry();
        let started = 0;
        const dispose = registerChatCommands(registry, { help: () => { started += 1; } });
        expect(registry.execute(CHAT_COMMANDS.help)).toBe(true);
        expect(started).toBe(1);
        dispose();
        expect(registry.has(CHAT_COMMANDS.help)).toBe(false);
    });
});
