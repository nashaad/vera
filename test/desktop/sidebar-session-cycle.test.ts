import { expect, test } from "bun:test";

import { CommandRegistry } from "../../clients/ui/src/commands/registry.ts";
import { LAYOUT_COMMANDS, registerLayoutCommands } from "../../clients/ui/src/commands/layout-commands.ts";
import type { LayoutAction } from "../../clients/ui/src/layout/reducer.ts";
import {
    cycleSidebarSession,
    registerSidebarSessionCycle,
    type SidebarSessionCycleTarget,
} from "../../clients/ui/src/views/sidebar-session-cycle.ts";

test("@core sidebar session cycling wraps in order across projects and sessions", () => {
    expect(cycleSidebarSession(1)).toBe(false);

    let current: string | undefined;
    const targets: SidebarSessionCycleTarget[] = [
        { key: "project:pr1", open: () => { current = "project:pr1"; }, isCurrent: () => current === "project:pr1" },
        { key: "session:p1", open: () => { current = "session:p1"; }, isCurrent: () => current === "session:p1" },
        { key: "project:pr2", open: () => { current = "project:pr2"; }, isCurrent: () => current === "project:pr2" },
        { key: "session:s1", open: () => { current = "session:s1"; }, isCurrent: () => current === "session:s1" },
    ];
    const dispose = registerSidebarSessionCycle({
        getTargets: () => targets,
    });
    try {
        expect(cycleSidebarSession(1)).toBe(true);
        expect(current).toBe("project:pr1");
        expect(cycleSidebarSession(-1)).toBe(true);
        expect(current).toBe("session:s1");
        expect(cycleSidebarSession(1)).toBe(true);
        expect(current).toBe("project:pr1");
        expect(cycleSidebarSession(1)).toBe(true);
        expect(current).toBe("session:p1");
        expect(cycleSidebarSession(1)).toBe(true);
        expect(current).toBe("project:pr2");

        current = undefined;
        expect(cycleSidebarSession(-1)).toBe(true);
        expect<string | undefined>(current).toBe("session:s1");
    } finally {
        dispose();
    }
    expect(cycleSidebarSession(1)).toBe(false);
});

test("@core previous/next commands route to right-pane tabs, multi-tab center, or sidebar sessions", () => {
    const commands = new CommandRegistry();
    const layoutActions: LayoutAction[] = [];
    const sidebarDirections: Array<-1 | 1> = [];
    let multiCenter = false;
    const dispose = registerLayoutCommands(
        commands,
        (action) => layoutActions.push(action),
        undefined,
        undefined,
        undefined,
        {
            rightPaneShown: () => true,
            centerHasSeveralTabs: () => multiCenter,
            cycleSidebar: (direction) => {
                sidebarDirections.push(direction);
                return true;
            },
        },
    );
    try {
        commands.execute(LAYOUT_COMMANDS.nextTab, { area: "rightPane" });
        expect(layoutActions).toEqual([{ type: "cycleTab", direction: 1, area: "rightPane" }]);
        expect(sidebarDirections).toEqual([]);

        layoutActions.length = 0;
        commands.execute(LAYOUT_COMMANDS.nextTab, { area: "center" });
        expect(layoutActions).toEqual([]);
        expect(sidebarDirections).toEqual([1]);

        multiCenter = true;
        commands.execute(LAYOUT_COMMANDS.previousTab, { area: "center" });
        expect(layoutActions).toEqual([{ type: "cycleTab", direction: -1, area: "center" }]);
        expect(sidebarDirections).toEqual([1]);

        layoutActions.length = 0;
        multiCenter = false;
        layoutActions.length = 0;
        commands.execute(LAYOUT_COMMANDS.previousTab);
        expect(layoutActions).toEqual([]);
        expect(sidebarDirections).toEqual([1, -1]);
    } finally {
        dispose();
    }
});
