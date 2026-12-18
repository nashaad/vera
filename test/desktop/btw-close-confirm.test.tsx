import { afterEach, expect, test } from "bun:test";
import { Window } from "happy-dom";
import { act, useRef, useState } from "react";

import { closeChatTab } from "../../clients/ui/src/chat/open.ts";
import { chatTabs } from "../../clients/ui/src/chat/store.ts";
import { CommandRegistry } from "../../clients/ui/src/commands/registry.ts";
import { LAYOUT_COMMANDS } from "../../clients/ui/src/commands/layout-commands.ts";
import { ContributionRegistry } from "../../clients/ui/src/registry/contributions.ts";
import { registerCoreContributions } from "../../clients/ui/src/registry/core.ts";
import { RouterProvider, useRouter, type Router } from "../../clients/ui/src/pages/router.tsx";
import { initialWorkbenchState, reduceWorkbench, type WorkbenchAction } from "../../clients/ui/src/workbench/state.ts";

const restore: (() => void)[] = [];

afterEach(() => {
    for (const undo of restore.splice(0).reverse()) undo();
});

async function mountSidekickTab() {
    const window = new Window({ url: "https://example.test/" });
    const globals: Record<string, unknown> = {
        window, document: window.document, navigator: window.navigator, Node: window.Node,
        HTMLElement: window.HTMLElement, Event: window.Event, MouseEvent: window.MouseEvent,
        getComputedStyle: window.getComputedStyle.bind(window), IS_REACT_ACT_ENVIRONMENT: true,
    };
    for (const [key, value] of Object.entries(globals)) {
        const previous = Object.getOwnPropertyDescriptor(globalThis, key);
        Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
        restore.push(() => {
            if (previous === undefined) Reflect.deleteProperty(globalThis, key);
            else Object.defineProperty(globalThis, key, previous);
        });
    }
    const contributions = new ContributionRegistry();
    registerCoreContributions(contributions);
    const registry = contributions.snapshot();
    const commands = new CommandRegistry();
    const tab = "tab.chat-side";
    chatTabs.add(tab, { kind: "sidekick", agentId: "side", title: "Btw", folder: undefined, chat: false, primary: "main" });
    restore.push(() => chatTabs.drop([tab]));
    const start = reduceWorkbench(initialWorkbenchState(), { type: "layout", action: { type: "openTab", container: "core.chat", tab, area: "rightPane" } }, registry);
    let router!: Router;
    function Observe() { router = useRouter(); return null; }
    function Harness() {
        const [state, setState] = useState(start);
        const ref = useRef(state);
        const propose = (action: WorkbenchAction) => reduceWorkbench(ref.current, action, registry);
        const dispatch = (action: WorkbenchAction) => { ref.current = propose(action); setState(ref.current); };
        return <RouterProvider commands={commands}
            loaded workbench={state} restoredSessionId={undefined} dispatchWorkbench={dispatch}
            getWorkbench={() => ref.current} proposeWorkbench={propose}><Observe /></RouterProvider>;
    }
    const container = window.document.createElement("div");
    window.document.body.appendChild(container);
    const { createRoot } = await import("react-dom/client");
    const root = createRoot(container as unknown as HTMLElement);
    await act(async () => root.render(<Harness />));
    restore.push(() => act(() => root.unmount()));
    const button = (label: string) => Array.from(window.document.querySelectorAll("button")).find((entry) => entry.textContent === label);
    return {
        tab,
        commands,
        router: () => router,
        open: () => router.workbench.layout.panes.rightPane.tabs.some((entry) => entry.id === tab),
        asked: () => window.document.body.textContent?.includes("End this BTW chat?") === true,
        answer: (label: "Cancel" | "End BTW chat") => act(async () => button(label)!.click()),
    };
}

test("@core every way of closing a side chat asks first, and Cancel keeps it", async () => {
    const view = await mountSidekickTab();
    const closes = [
        () => view.router().dispatchLayout({ type: "closeTab", tab: view.tab }),
        // /btw close
        () => closeChatTab({ layout: view.router().workbench.layout as never, dispatch: view.router().dispatchLayout }, view.tab),
        () => view.router().dispatchLayout({ type: "closeActiveTab", area: "rightPane" }),
        () => view.commands.execute(LAYOUT_COMMANDS.tabClose, { tab: view.tab }),
    ];
    for (const close of closes) {
        await act(async () => close());
        expect(view.asked()).toBe(true);
        expect(view.open()).toBe(true);
        await view.answer("Cancel");
        expect(view.asked()).toBe(false);
        expect(view.open()).toBe(true);
    }
    await act(async () => closes[2]!());
    await view.answer("End BTW chat");
    expect(view.asked()).toBe(false);
    expect(view.open()).toBe(false);
});

test("a side chat that is already gone closes without asking", async () => {
    const view = await mountSidekickTab();
    await act(async () => view.router().dispatchLayout({ type: "closeTab", tab: view.tab, automatic: true }));
    expect(view.asked()).toBe(false);
    expect(view.open()).toBe(false);
});
