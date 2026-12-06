import { expect, test } from "bun:test";

import type { DesktopBridge } from "../../clients/ui/src/protocol/bridge.ts";
import { addToChatTarget } from "../../clients/ui/src/views/add-to-chat.ts";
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
