import { expect, test } from "bun:test";
import { Window } from "happy-dom";
import { act, useRef, useState, type ReactNode } from "react";

import { CommandRegistry } from "../../clients/ui/src/commands/registry.ts";
import { Overlays } from "../../clients/ui/src/overlays/Overlays.tsx";
import { closeOverlay, openedOverlay, openOverlay } from "../../clients/ui/src/overlays/store.ts";
import { RouterProvider } from "../../clients/ui/src/pages/router.tsx";
import type { BackgroundTaskResponse } from "../../clients/ui/src/protocol/backgroundTaskFacts.ts";
import { BackgroundTasks } from "../../clients/ui/src/session/BackgroundTasks.tsx";
import { closeBackgroundTasks, openBackgroundTasks } from "../../clients/ui/src/session/backgroundTasksPanel.ts";
import { QuitBackgroundCommandsSheet } from "../../clients/ui/src/session/QuitBackgroundCommandsSheet.tsx";
import { ViewEnvContext, type ViewEnvironment } from "../../clients/ui/src/views/env.tsx";
import { WorkbenchContext, type WorkbenchApi } from "../../clients/ui/src/workbench/context.tsx";
import { initialWorkbenchState, reduceWorkbench, type WorkbenchAction } from "../../clients/ui/src/workbench/state.ts";

function TestRouter({ commands, children }: { readonly commands: CommandRegistry; readonly children: ReactNode }) {
    const [state, setState] = useState(initialWorkbenchState);
    const current = useRef(state);
    const propose = (action: WorkbenchAction) => reduceWorkbench(current.current, action, { containers: [], views: [] });
    const dispatch = (action: WorkbenchAction) => { current.current = propose(action); setState(current.current); };
    return <RouterProvider commands={commands} layoutDispatch={(action) => dispatch({ type: "layout", action })}
        loaded workbench={state} restoredSessionId={undefined} dispatchWorkbench={dispatch}
        getWorkbench={() => current.current} proposeWorkbench={propose}>{children}</RouterProvider>;
}

test("@core opening a sheet replaces the one already open", async () => {
    await withSheets(async ({ shown, run, escape }) => {
        await run(openBackgroundTasks);
        expect(shown()).toEqual(["background-commands"]);
        await run(() => openOverlay("palette"));
        expect(shown()).toEqual(["palette"]);
        await run(openBackgroundTasks);
        expect(shown()).toEqual(["background-commands"]);
        expect(openedOverlay()).toBeUndefined();
        await escape();
        expect(shown()).toEqual([]);
    });
});

test("@core a confirmation stacks on the open sheet and Escape closes only the top one", async () => {
    await withSheets(async ({ shown, run, escape, confirm }) => {
        await run(openBackgroundTasks);
        await confirm("shown");
        expect(shown()).toEqual(["quit-background-commands", "background-commands"]);
        expect(await escape()).toBe(true);
        expect(shown()).toEqual(["background-commands"]);
        await escape();
        expect(shown()).toEqual([]);
    });
});

test("Escape typed in the palette under a confirmation closes the confirmation", async () => {
    await withSheets(async ({ shown, run, escape, confirm }) => {
        await run(() => openOverlay("palette"));
        await confirm("shown");
        await escape(".palette-input input");
        expect(shown()).toEqual(["palette"]);
        await escape(".palette-input input");
        expect(shown()).toEqual([]);
    });
});

test("a confirmation keeps other sheets from opening unless its pane is hidden", async () => {
    await withSheets(async ({ shown, run, confirm }) => {
        await confirm("shown");
        await run(openBackgroundTasks);
        await run(() => openOverlay("palette"));
        expect(shown()).toEqual(["quit-background-commands"]);
        await confirm("hidden");
        await run(() => openOverlay("palette"));
        expect(shown()).toContain("palette");
    });
});

test("a quit confirmation puts focus on Cancel and hands it back", async () => {
    await withSheets(async ({ run, escape, confirm, focused }) => {
        await run(() => openOverlay("palette"));
        const typing = focused();
        expect(typing?.tagName).toBe("INPUT");
        await confirm("shown");
        expect(focused()?.textContent).toBe("Cancel");
        await escape();
        expect(focused()).toBe(typing);
    });
});

interface SheetControls {
    // The sheets on screen by name, in document order: a sheet mounted on the body comes last.
    readonly shown: () => readonly string[];
    readonly run: (action: () => void) => Promise<void>;
    // Presses Escape and says whether a sheet used the key.
    readonly escape: (target?: string) => Promise<boolean>;
    readonly confirm: (state: "shown" | "hidden") => Promise<void>;
    readonly focused: () => { readonly tagName: string; readonly textContent: string | null } | null;
}

async function withSheets(body: (controls: SheetControls) => Promise<void>): Promise<void> {
    const window = new Window({ url: "https://example.test/" });
    const previous = new Map<string, PropertyDescriptor | undefined>();
    const globals: Record<string, unknown> = {
        window, document: window.document, navigator: window.navigator, Node: window.Node,
        HTMLElement: window.HTMLElement, Event: window.Event, MouseEvent: window.MouseEvent,
        getComputedStyle: window.getComputedStyle.bind(window), IS_REACT_ACT_ENVIRONMENT: true,
    };
    for (const [key, value] of Object.entries(globals)) {
        previous.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
        Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
    }
    const request = async (): Promise<BackgroundTaskResponse> => ({ result: { commands: [], runningCount: 0, hasMore: false, unavailable: 0 } });
    const environment = { connection: { phase: "attached", sessionRows: [] }, backgroundCommands: request } as unknown as ViewEnvironment;
    const commands = new CommandRegistry();
    const container = window.document.createElement("div");
    window.document.body.appendChild(container);
    const { createRoot } = await import("react-dom/client");
    const root = createRoot(container as unknown as HTMLElement);
    let state: "none" | "shown" | "hidden" = "none";
    const render = (): void => {
        const prompt: ReactNode = state === "none" ? null : (
            <div hidden={state === "hidden"}>
                <QuitBackgroundCommandsSheet count={1} onCancel={() => { state = "none"; render(); }} onKeepRunning={() => {}} onStop={() => {}} />
            </div>
        );
        root.render(<ViewEnvContext.Provider value={environment}>
            <TestRouter commands={commands}>
                <WorkbenchContext.Provider value={{} as WorkbenchApi}>
                    <BackgroundTasks /><Overlays commands={commands} />{prompt}
                </WorkbenchContext.Provider>
            </TestRouter>
        </ViewEnvContext.Provider>);
    };
    const run = async (action: () => void) => { await act(async () => { action(); }); };
    try {
        await run(render);
        await body({
            run,
            shown: () => Array.from(window.document.querySelectorAll("[role='dialog']"), (dialog) => dialog.getAttribute("data-overlay") ?? ""),
            escape: async (target) => {
                const element = target === undefined ? window.document.body : window.document.querySelector(target);
                if (!element) throw new Error(`Missing ${target}`);
                const event = new window.KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true });
                await run(() => { element.dispatchEvent(event); });
                return event.defaultPrevented;
            },
            confirm: async (next) => { await run(() => { state = next; render(); }); },
            focused: () => window.document.activeElement,
        });
    } finally {
        await run(() => {
            closeBackgroundTasks();
            closeOverlay();
            root.unmount();
        });
        await window.happyDOM.close();
        for (const [key, descriptor] of previous) {
            if (descriptor) Object.defineProperty(globalThis, key, descriptor);
            else Reflect.deleteProperty(globalThis, key);
        }
    }
}
