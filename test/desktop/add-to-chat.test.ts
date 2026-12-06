import { expect, test } from "bun:test";

import type { ModelEntry } from "../../clients/ui/src/models/settings.ts";
import type { DesktopBridge } from "../../clients/ui/src/protocol/bridge.ts";
import { addToChatStatus, addToChatTarget } from "../../clients/ui/src/views/add-to-chat.ts";
import type { ActiveSession } from "../../clients/ui/src/session/activeSession.ts";

const bridge = {} as DesktopBridge;
const home = { kind: "home" } as const;
const otherHome = { kind: "home", folder: "/nest" } as const;
const settings = { kind: "settings" } as const;
const sessionRoute = { kind: "session", agentId: "crow", title: "Crow" } as const;
const session = { agentId: "crow", contentId: "tab.crow", bridge } as ActiveSession;
const newChat = { route: home, pick: () => {} };
const right = { visible: true, tabs: [{ id: "tab.crow" }] };

test("@core Add to chat takes the shown session, else its own New Chat, else nothing", () => {
    expect(addToChatTarget(sessionRoute, session, newChat)).toEqual({ kind: "session", session });
    expect(addToChatTarget(home, session, newChat, right)).toEqual({ kind: "session", session });
    expect(addToChatTarget(home, session, newChat)).toEqual({ kind: "new-chat", newChat });
    expect(addToChatTarget(home, undefined, newChat)).toEqual({ kind: "new-chat", newChat });
    expect(addToChatTarget(settings, session, newChat)).toEqual({ kind: "none" });
    expect(addToChatTarget(settings, undefined, newChat)).toEqual({ kind: "none" });
    expect(addToChatTarget(sessionRoute, undefined, newChat)).toEqual({ kind: "none" });
});

test("@core a session left open on another page cannot receive Discover's pick", () => {
    const hidden = { visible: true, tabs: [{ id: "page.discover" }] };
    expect(addToChatTarget(settings, session, undefined, hidden)).toEqual({ kind: "none" });
    expect(addToChatTarget(settings, session, undefined, { ...right, visible: false })).toEqual({ kind: "none" });
    expect(addToChatTarget(sessionRoute, { ...session, agentId: "other" }, undefined)).toEqual({ kind: "none" });
});

test("@core a New Chat left on another page cannot receive Discover's pick", () => {
    expect(addToChatTarget({ kind: "home" }, undefined, newChat)).toEqual({ kind: "new-chat", newChat });
    expect(addToChatTarget(otherHome, undefined, newChat)).toEqual({ kind: "none" });
    expect(addToChatTarget({ kind: "extension", path: "/x/notes", title: "Notes" }, undefined, newChat)).toEqual({ kind: "none" });
});

test("@core Discover's status follows the page after a New Chat add", () => {
    const entry: ModelEntry = { provider: "deepseek", model: "flash", label: "Flash", onPareto: false, verified: false, hidden: false, recommended: true, levels: [], available: true };
    const providerName = (provider: string) => provider === "deepseek" ? "DeepSeek" : provider;
    const chosen = { ...newChat, choice: { provider: "deepseek", model: "flash" } };
    const status = (route: typeof home | typeof settings | typeof sessionRoute, shown: ActiveSession | undefined) =>
        addToChatStatus(addToChatTarget(route, shown, chosen), entry, providerName, true);
    expect(status(home, undefined)).toBe("In New Chat");
    expect(status(settings, undefined)).toBe("No chat open");
    expect(status(sessionRoute, session)).toBe("In this chat");
    expect(addToChatStatus(addToChatTarget(home, undefined, newChat), entry, providerName, true)).toBe("Via DeepSeek");
    expect(addToChatStatus(addToChatTarget(home, undefined, chosen), entry, providerName, false)).toBe("New Chat will use Flash");
});
