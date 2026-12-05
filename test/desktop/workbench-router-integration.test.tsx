import { expect, test } from "bun:test";
import { Window } from "happy-dom";
import { act, useRef, useState } from "react";

import { CommandRegistry } from "../../clients/ui/src/commands/registry.ts";
import { ContributionRegistry } from "../../clients/ui/src/registry/contributions.ts";
import { registerCoreContributions } from "../../clients/ui/src/registry/core.ts";
import { registerArcDraft } from "../../clients/ui/src/pages/arc/draft-guard.ts";
import { RouterProvider, useRouter, type Router } from "../../clients/ui/src/pages/router.tsx";
import { initialWorkbenchState, reduceWorkbench, type WorkbenchAction } from "../../clients/ui/src/workbench/state.ts";

test("@core router uses one snapshot and revalidates guarded moves", async () => {
    const window = new Window({ url: "https://example.test/" });
    const globals: Record<string, unknown> = {
        window, document: window.document, navigator: window.navigator, Node: window.Node,
        HTMLElement: window.HTMLElement, Event: window.Event, MouseEvent: window.MouseEvent,
        getComputedStyle: window.getComputedStyle.bind(window), IS_REACT_ACT_ENVIRONMENT: true,
    };
    const previous = new Map<string, PropertyDescriptor | undefined>();
    for (const [key, value] of Object.entries(globals)) {
        previous.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
        Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
    }
    const contributions = new ContributionRegistry();
    registerCoreContributions(contributions);
    const registry = contributions.snapshot();
    const commands = new CommandRegistry();
    let start = initialWorkbenchState();
    start = reduceWorkbench(start, { type: "router", action: { type: "navigate", route: { kind: "arcTask", taskId: "crow" } } }, registry);
    start = reduceWorkbench(start, { type: "layout", action: { type: "openTab", container: "core.chat", tab: "chat" } }, registry);
    let router: Router;
    let dispatch: (action: WorkbenchAction) => void = () => {};
    function Observe() { router = useRouter(); return null; }
    function Harness() {
        const [state, setState] = useState(start);
        const ref = useRef(state);
        const propose = (action: WorkbenchAction) => reduceWorkbench(ref.current, action, registry);
        dispatch = (action) => { ref.current = propose(action); setState(ref.current); };
        return <RouterProvider commands={commands}
            loaded workbench={state} restoredSessionId={undefined} dispatchWorkbench={dispatch}
            getWorkbench={() => ref.current} proposeWorkbench={propose}><Observe /></RouterProvider>;
    }
    const container = window.document.createElement("div");
    window.document.body.appendChild(container);
    const { createRoot } = await import("react-dom/client");
    const root = createRoot(container as unknown as HTMLElement);
    let discarded = 0;
    let dirty = true;
    const unregister = registerArcDraft({ tab: start.layout.panes.center.active, isDirty: () => dirty, isSaving: () => false, discard: () => { discarded += 1; dirty = false; } });
    try {
        await act(async () => root.render(<Harness />));
        expect(router!.commands).toBe(commands);
        expect(router!.workbench).toBe(start);
        const move = { type: "moveContent", from: "rightPane", tab: "chat", route: { kind: "session", agentId: "crow", title: "Crow" }, expectedCenter: start.layout.panes.center.active, expectedRoute: { kind: "arcTask", taskId: "crow" } } as const;
        expect(router!.canMoveContent(move)).toBe(true);
        await act(async () => router!.navigate({ kind: "arcTasks" }));
        expect(discarded).toBe(0);
        expect(router!.workbench.layout.panes.center.tabs.some((tab) => tab.id === start.layout.panes.center.active)).toBe(true);
        await act(async () => router!.dispatchLayout({ type: "activateTab", tab: start.layout.panes.center.active! }));
        await act(async () => router!.dispatchLayout({ type: "closeTab", tab: start.layout.panes.center.active! }));
        const keep = Array.from(window.document.querySelectorAll("button")).find((entry) => entry.textContent === "Keep editing");
        expect(keep).toBeDefined();
        await act(async () => keep!.click());
        expect(discarded).toBe(0);
        await act(async () => router!.dispatchLayout({ type: "closeTab", tab: start.layout.panes.center.active! }));
        expect(router!.workbench.layout.panes.center.tabs.some((tab) => tab.id === start.layout.panes.center.active)).toBe(true);
        await act(async () => dispatch({ type: "layout", action: { type: "closeTab", tab: start.layout.panes.center.active! } }));
        const button = Array.from(window.document.querySelectorAll("button")).find((entry) => entry.textContent?.includes("Discard"));
        expect(button).toBeDefined();
        await act(async () => button!.click());
        expect(discarded).toBe(0);
        expect(router!.canMoveContent(move)).toBe(false);
        expect(router!.workbench.layout.panes.center.tabs.some((tab) => tab.id === start.layout.panes.center.active)).toBe(false);

        await act(async () => router!.navigate({ kind: "arcTask", taskId: "crow" }));
        const task = router!.workbench.layout.panes.center.active!;
        const release = registerArcDraft({ tab: task, isDirty: () => dirty, isSaving: () => false, discard: () => { discarded += 1; dirty = false; } });
        try {
            await act(async () => router!.dispatchLayout({ type: "closeTab", tab: task }));
            const confirm = Array.from(window.document.querySelectorAll("button")).find((entry) => entry.textContent === "Discard changes");
            expect(confirm).toBeDefined();
            await act(async () => confirm!.click());
            expect(discarded).toBe(1);
            expect(router!.workbench.layout.panes.center.tabs.some((tab) => tab.id === task)).toBe(false);
        } finally {
            release();
        }
    } finally {
        unregister();
        await act(async () => root.unmount());
        await window.happyDOM.close();
        for (const [key, descriptor] of previous) {
            if (descriptor) Object.defineProperty(globalThis, key, descriptor);
            else Reflect.deleteProperty(globalThis, key);
        }
    }
});
