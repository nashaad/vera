import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Window } from "happy-dom";
import { act, useState } from "react";
import type { Root } from "react-dom/client";

import { ArcShellPage, type ArcShellPageProps } from "../../clients/ui/src/pages/arc/ArcShellPage.tsx";
import { createArcSource } from "../../clients/ui/src/pages/arc/arc-source.ts";
import { ArcSourcesProvider } from "../../clients/ui/src/pages/arc/sources.tsx";
import type { Route } from "../../clients/ui/src/pages/routes.ts";
import { ARC_PAGE_POLL_MS } from "../../clients/ui/src/state/frameBudget.ts";
import { ViewEnvContext } from "../../clients/ui/src/views/env.tsx";
import { DEFAULT_ARC_HOME_SETTINGS } from "../../clients/ui/src/protocol/arcHomeSettings.ts";
import type { DesktopBridge, DesktopEvent } from "../../clients/ui/src/protocol/bridge.ts";
import { openArcStore, runArcOperation } from "../../packages/arc/src/index.ts";
import { editorGlobals } from "./editor-dom.ts";
import type { ArcOperationPorts } from "../../packages/arc/src/index.ts";

let cleanup: (() => Promise<void>) | undefined;

afterEach(async () => {
    await cleanup?.();
    cleanup = undefined;
});

interface RoutedShellProps {
    readonly initial: Route;
    readonly onOpenTask: ArcShellPageProps["onOpenTask"];
}

// Holds the route the way the window does, so the page can move itself with its own tabs and buttons.
function RoutedShell({ initial, onOpenTask }: RoutedShellProps) {
    const [route, setRoute] = useState<Route>(initial);
    return <ArcShellPage route={route} homeAssessment visit={setRoute} onOpenTask={onOpenTask} onOpenTasks={() => setRoute({ kind: "arcTasks" })} />;
}

async function setup() {
    const dir = mkdtempSync(join(tmpdir(), "arc-kept-pages-"));
    const store = openArcStore({ path: join(dir, "store.sqlite"), account: "crow", place: "ship" });
    const ports: ArcOperationPorts = { store: () => store, identity: () => ({ account: "crow", place: "ship" }) };
    const calls: Array<{ name: string; params: unknown }> = [];
    const arc = (async (name: string, params: unknown) => {
        calls.push({ name, params });
        const result = runArcOperation(ports, name, params);
        if (result && typeof result === "object" && "code" in result && "message" in result) {
            return { ok: false, ...result };
        }
        return { ok: true, result };
    }) as DesktopBridge["arc"];
    const source = createArcSource({ arc });
    const window = new Window({ url: "https://example.test/" });
    const previous = new Map<string, PropertyDescriptor | undefined>();
    const globals: Record<string, unknown> = {
        ...editorGlobals(window), window, document: window.document, navigator: window.navigator,
        HTMLElement: window.HTMLElement, Node: window.Node, Event: window.Event, CustomEvent: window.CustomEvent,
        MouseEvent: window.MouseEvent, IS_REACT_ACT_ENVIRONMENT: true,
        requestAnimationFrame: window.requestAnimationFrame.bind(window),
        cancelAnimationFrame: window.cancelAnimationFrame.bind(window),
        getComputedStyle: window.getComputedStyle.bind(window),
        IntersectionObserver: undefined, ResizeObserver: undefined,
    };
    for (const [key, value] of Object.entries(globals)) {
        previous.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
        Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
    }
    Object.defineProperty(window, "veraDesktop", { value: {
        arc,
        loadArcHomeSettings: async () => DEFAULT_ARC_HOME_SETTINGS,
        getWindowShown: () => true,
        onEvent: (_listener: (event: DesktopEvent) => void) => () => {},
    } });
    const pristineRect = Object.getOwnPropertyDescriptor(window.HTMLElement.prototype, "getBoundingClientRect");
    window.HTMLElement.prototype.getBoundingClientRect = () => ({ x: 0, y: 0, left: 0, top: 0, right: 1000, bottom: 500, width: 1000, height: 500, toJSON: () => ({}) });
    const container = window.document.createElement("div");
    window.document.body.appendChild(container);
    const { createRoot } = await import("react-dom/client");
    const root: Root = createRoot(container as unknown as HTMLElement);
    let renders = 0;
    const render = async (route: Route) => {
        renders += 1;
        await act(async () => {
            root.render(<ViewEnvContext.Provider value={null}>
                <ArcSourcesProvider sources={{ arc: source, todos: source, savedFilters: source }}>
                    <RoutedShell key={renders} initial={route} onOpenTask={() => {}} />
                </ArcSourcesProvider>
            </ViewEnvContext.Provider>);
        });
        await settle();
    };
    async function settle(ms = 5) {
        for (let i = 0; i < 8; i++) {
            await act(async () => { await new Promise((resolve) => setTimeout(resolve, ms)); });
        }
    }
    cleanup = async () => {
        await act(async () => { root.unmount(); });
        if (pristineRect === undefined) Reflect.deleteProperty(window.HTMLElement.prototype, "getBoundingClientRect");
        else Object.defineProperty(window.HTMLElement.prototype, "getBoundingClientRect", pristineRect);
        await window.happyDOM.close();
        store.close();
        rmSync(dir, { recursive: true, force: true });
        for (const [key, descriptor] of previous) {
            if (descriptor) Object.defineProperty(globalThis, key, descriptor);
            else Reflect.deleteProperty(globalThis, key);
        }
    };
    const shownPage = (): HTMLElement => container.querySelector<HTMLElement>(".arc-frame-view:not([hidden])") ?? container;
    const tab = (name: string) => Array.from(container.querySelectorAll<HTMLButtonElement>('nav[aria-label="Arc"] button'))
        .find((item) => item.textContent?.trim() === name)!;
    const pageButton = (name: string) => Array.from(shownPage().querySelectorAll<HTMLButtonElement>("button"))
        .find((item) => item.textContent?.trim() === name)!;
    const press = async (element: HTMLButtonElement) => {
        await act(async () => element.click());
        await settle();
    };
    const announceRecordClosed = async () => {
        await act(async () => { window.document.dispatchEvent(new window.Event("arc-record-closed")); });
        await settle();
    };
    const wait = async (ms: number) => { await act(async () => { await new Promise((resolve) => setTimeout(resolve, ms)); }); };
    return { store, container, calls, render, settle, shownPage, tab, pageButton, press, announceRecordClosed, wait };
}

test("@core an off-screen Tasks page makes no source calls and reads again when its tab is chosen", async () => {
    const ctx = await setup();
    await ctx.render({ kind: "arcTasks" });
    ctx.store.createTask({ title: "Chart the shoals" });
    await ctx.press(ctx.tab("Projects"));
    ctx.calls.length = 0;
    await ctx.wait(ARC_PAGE_POLL_MS + 500);
    expect(ctx.calls.filter((call) => call.name === "list_tasks")).toEqual([]);
    await ctx.press(ctx.tab("Tasks"));
    expect(ctx.calls.filter((call) => call.name === "list_tasks").length).toBeGreaterThan(0);
    expect(ctx.shownPage().textContent).toContain("Chart the shoals");
}, 20_000);

test("@core an unsaved filter on Tasks is still there after visiting Projects and coming back", async () => {
    const ctx = await setup();
    await ctx.render({ kind: "arcTasks" });
    await ctx.press(ctx.pageButton("Open only"));
    expect(ctx.pageButton("Open only").getAttribute("aria-pressed")).toBe("true");
    await ctx.press(ctx.tab("Projects"));
    await ctx.press(ctx.tab("Tasks"));
    expect(ctx.pageButton("Open only").getAttribute("aria-pressed")).toBe("true");
});

test("@core a priority-filtered list does not leak its priority filter into plain Tasks", async () => {
    const ctx = await setup();
    await ctx.render({ kind: "arcTasks", criteria: { priority: 1 } });
    expect(ctx.shownPage().textContent).toContain("Priority · P1");
    await ctx.press(ctx.tab("Tasks"));
    expect(ctx.shownPage().textContent).not.toContain("Priority · P1");
});

test("@core choosing a priority on Home again filters the list after it was cleared, and leaves plain Tasks alone", async () => {
    const ctx = await setup();
    ctx.store.createTask({ title: "Chart the shoals", priority: 1 });
    ctx.store.createTask({ title: "Mend the nets", priority: 3 });
    await ctx.render({ kind: "arcTasks" });
    const plainSearch = ctx.shownPage().querySelector('input[type="search"]')!;
    const choosePriority = async () => {
        await ctx.press(ctx.tab("Home"));
        await ctx.press(ctx.shownPage().querySelector<HTMLButtonElement>('button[aria-label*="P1"]')!);
    };
    await choosePriority();
    expect(ctx.shownPage().textContent).toContain("Priority · P1");
    await ctx.press(ctx.pageButton("All tasks"));
    expect(ctx.shownPage().textContent).toContain("Mend the nets");
    await choosePriority();
    expect(ctx.shownPage().textContent).toContain("Priority · P1");
    expect(ctx.shownPage().textContent).not.toContain("Mend the nets");
    expect(plainSearch.isConnected).toBe(true);
}, 20_000);

test("@core Home keeps the hidden line open after a visit to Tasks and back, on one mounted Home page", async () => {
    const ctx = await setup();
    const task = ctx.store.createTask({ title: "Hold the anchor" });
    ctx.store.setHealthMark({ kind: "task", key: task.shortId, until: null });
    await ctx.render({ kind: "arcHome" });
    const toggle = () => ctx.shownPage().querySelector<HTMLButtonElement>(".arc-home-hidden-toggle");
    expect(toggle()?.textContent).toBe("1 hidden");
    await ctx.press(toggle()!);
    expect(toggle()?.getAttribute("aria-expanded")).toBe("true");
    expect(ctx.container.querySelectorAll(".arc-home-page").length).toBe(1);
    await ctx.press(ctx.tab("Tasks"));
    expect(ctx.container.querySelectorAll(".arc-home-page").length).toBe(1);
    await ctx.press(ctx.tab("Home"));
    expect(ctx.container.querySelectorAll(".arc-home-page").length).toBe(1);
    expect(toggle()?.getAttribute("aria-expanded")).toBe("true");
});

test("@core creating and closing a task refreshes the list on screen", async () => {
    const ctx = await setup();
    await ctx.render({ kind: "arcTasks" });
    await ctx.press(ctx.pageButton("Open only"));
    const task = ctx.store.createTask({ title: "Mend the sails" });
    await ctx.announceRecordClosed();
    expect(ctx.shownPage().textContent).toContain("Mend the sails");
    ctx.store.transitionTask(task.id, "publish");
    ctx.store.transitionTask(task.id, "start");
    await ctx.announceRecordClosed();
    expect(ctx.shownPage().textContent).toContain("Mend the sails");
    ctx.store.transitionTask(task.id, "done");
    await ctx.announceRecordClosed();
    expect(ctx.shownPage().textContent).not.toContain("Mend the sails");
}, 20_000);

test("@core a list that was off screen shows a change made while it was hidden", async () => {
    const ctx = await setup();
    await ctx.render({ kind: "arcTasks" });
    await ctx.press(ctx.tab("Projects"));
    ctx.store.createTask({ title: "Reef survey" });
    await ctx.announceRecordClosed();
    await ctx.press(ctx.tab("Tasks"));
    expect(ctx.shownPage().textContent).toContain("Reef survey");
}, 20_000);

test("@core Todos shows a todo added while another tab was on screen", async () => {
    const ctx = await setup();
    await ctx.render({ kind: "arcTodos" });
    expect(ctx.shownPage().textContent).toContain("No open todos.");
    await ctx.press(ctx.tab("Tasks"));
    ctx.store.createTodo({ title: "Feed the parrot", status: "ready" });
    await ctx.press(ctx.tab("Todos"));
    expect(ctx.shownPage().textContent).toContain("Feed the parrot");
}, 20_000);
