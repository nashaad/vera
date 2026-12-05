import { expect, test } from "bun:test";

import type { DesktopBridge } from "../../clients/ui/src/protocol/bridge.ts";
import { isCurrentDesktopWatch, unwatchDesktopSession, watchDesktopSession, watchedDesktopSessions } from "../../clients/ui/src/protocol/watchedSessions.ts";

test("@core stale cleanup cannot unwatch a reassigned chat slot", () => {
    const calls: string[] = [];
    const bridge = {
        watchSession: (pane: string, agentId: string) => calls.push(`watch:${pane}:${agentId}`),
        unwatchSession: (pane: string) => calls.push(`unwatch:${pane}`),
    } as unknown as DesktopBridge;
    const old = Symbol();
    const current = Symbol();
    try {
        watchDesktopSession(bridge, "chat:0", "old", old);
        watchDesktopSession(bridge, "chat:0", "new", current);
        unwatchDesktopSession(bridge, "chat:0", old);
        expect(isCurrentDesktopWatch("chat:0", old)).toBe(false);
        expect(isCurrentDesktopWatch("chat:0", current)).toBe(true);
        expect(watchedDesktopSessions()).toContain("new");
        expect(calls).toEqual(["watch:chat:0:old", "watch:chat:0:new"]);
        unwatchDesktopSession(bridge, "chat:0", current);
        expect(calls).toEqual(["watch:chat:0:old", "watch:chat:0:new", "unwatch:chat:0"]);
    } finally {
        unwatchDesktopSession(bridge, "chat:0");
    }
});
