import { expect, test } from "bun:test";

import type { DesktopBridge } from "../../clients/ui/src/protocol/bridge.ts";
import { activeSession, clearActiveSession, publishActiveSession, sessionForPlacement } from "../../clients/ui/src/session/activeSession.ts";
import { initialWatch } from "../../clients/ui/src/session/transcript.ts";

test("late cleanup cannot clear another content instance of the same agent", () => {
    const session = {
        bridge: {} as DesktopBridge,
        agentId: "crow",
        contentId: "first",
        pane: "main" as const,
        title: "Crow",
        chat: false,
        watch: initialWatch("crow"),
        send: () => undefined,
        start: () => undefined,
    };
    publishActiveSession(session);
    publishActiveSession({ ...session, contentId: "second", pane: "chat:0" });
    clearActiveSession("first");
    expect(activeSession()?.contentId).toBe("second");
    expect(activeSession()?.pane).toBe("chat:0");
    clearActiveSession("second");
    expect(activeSession()).toBeUndefined();
});

test("@core session-bound tools follow the live primary in the right pane", () => {
    const session = {
        bridge: {} as DesktopBridge,
        agentId: "crow",
        contentId: "tab.crow",
        pane: "chat:0" as const,
        title: "Crow",
        chat: false,
        watch: initialWatch("crow"),
        send: () => undefined,
        start: () => undefined,
    };
    const right = { visible: true, tabs: [{ id: "tab.crow" }] };
    const home = { kind: "home" } as const;
    const center = { kind: "session", agentId: "crow", title: "Crow", workspace: "/nest" } as const;
    expect(sessionForPlacement(home, session, right)).toBe(session);
    expect(sessionForPlacement({ kind: "extension", path: "/x/notes", title: "Notes" }, session, right)).toBe(session);
    expect(sessionForPlacement(home, session, { ...right, visible: false })).toBeUndefined();
    expect(sessionForPlacement(home, session, { ...right, tabs: [] })).toBeUndefined();
    expect(sessionForPlacement(center, session)).toBe(session);
    expect(sessionForPlacement({ ...center, agentId: "other" }, session, right)).toBeUndefined();
});
