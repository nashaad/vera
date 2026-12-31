import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Window } from "happy-dom";
import { act, useState, useSyncExternalStore, type ReactNode } from "react";
import type { Root } from "react-dom/client";

import { TaskScopeContext } from "../../clients/ui/src/pages/arc/ScopedTaskLink.tsx";
import { ArcShellPage, type ArcShellPageProps } from "../../clients/ui/src/pages/arc/ArcShellPage.tsx";
import { CatalogNavigation } from "../../clients/ui/src/pages/arc/CatalogPage.tsx";
import { ArcSourceError, createArcSource } from "../../clients/ui/src/pages/arc/arc-source.ts";
import { ArcBoardController } from "../../clients/ui/src/pages/arc/board-controller.ts";
import { useArcPageVisibility } from "../../clients/ui/src/pages/arc/live-controls.tsx";
import { ArcSourcesProvider } from "../../clients/ui/src/pages/arc/sources.tsx";
import type { Route } from "../../clients/ui/src/pages/routes.ts";
import { OutputLog } from "../../clients/ui/src/state/outputLog.ts";
import { sessionRows } from "../../clients/ui/src/protocol/sessions.ts";
import { ViewEnvContext } from "../../clients/ui/src/views/env.tsx";
import { DEFAULT_ARC_HOME_SETTINGS } from "../../clients/ui/src/protocol/arcHomeSettings.ts";
import type { DesktopBridge, DesktopEvent } from "../../clients/ui/src/protocol/bridge.ts";
import { openArcStore, runArcOperation } from "../../packages/arc/src/index.ts";
import { editorGlobals, editorView, setEditorText, waitForEditor } from "./editor-dom.ts";
import type { ArcOperationPorts } from "../../packages/arc/src/index.ts";

let cleanup: (() => Promise<void>) | undefined;

interface RoutedShellProps {
    readonly initial: Route;
    readonly onOpenTask: (id: string) => void;
    readonly onOpenTasks?: ArcShellPageProps["onOpenTasks"];
}

// Holds the route the way the window does, so the page can move itself with its own tabs and buttons.
function RoutedShell({ initial, onOpenTask, onOpenTasks }: RoutedShellProps) {
    const [route, setRoute] = useState<Route>(initial);
    return <ArcShellPage route={route} visit={setRoute} onOpenTask={onOpenTask} {...(onOpenTasks ? { onOpenTasks } : {})} />;
}

afterEach(async () => {
    await cleanup?.();
    cleanup = undefined;
});

// Off-screen pages stay mounted in the same container, so checks read the page on screen only.
function shownPage(container: HTMLElement): HTMLElement {
    return container.querySelector<HTMLElement>(".arc-frame-view:not([hidden])") ?? container;
}

function frameButton(container: HTMLElement, label: string): HTMLButtonElement {
    return Array.from(container.querySelectorAll<HTMLButtonElement>(".arc-frame-row button, .arc-frame-view:not([hidden]) button"))
        .find((item) => item.textContent?.trim() === label)!;
}

function pageHeading(container: HTMLElement): string | null | undefined {
    return (container.querySelector(".arc-frame-view:not([hidden]) h1") ?? container.querySelector("main.arc-page h1") ?? container.querySelector(".arc-frame > h2"))?.textContent;
}

async function setup(unavailable = false, initiallyConnected = true, pendingStatus = false, starting = false) {
    const dir = mkdtempSync(join(tmpdir(), "arc-live-shell-"));
    const store = openArcStore({ path: join(dir, "store.sqlite"), account: "crow", place: "ship" });
    const ports: ArcOperationPorts = { store: () => unavailable ? null : store, identity: () => ({ account: "crow", place: "ship" }) };
    let connected = initiallyConnected;
    const listeners = new Set<(event: DesktopEvent) => void>();
    const calls: Array<{ name: string; params: unknown }> = [];
    const arc = (async (name: string, params: unknown) => {
        calls.push({ name, params });
        if (name === "status" && pendingStatus) return new Promise<never>(() => {});
        if (!connected) return { ok: false, code: "transport", message: "The host is not running." };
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
        onEvent: (listener: (event: DesktopEvent) => void) => {
            listeners.add(listener);
            return () => listeners.delete(listener);
        },
    } });
    const pristineRect = Object.getOwnPropertyDescriptor(window.HTMLElement.prototype, "getBoundingClientRect");
    window.HTMLElement.prototype.getBoundingClientRect = () => ({ x: 0, y: 0, left: 0, top: 0, right: 1000, bottom: 500, width: 1000, height: 500, toJSON: () => ({}) });
    const container = window.document.createElement("div");
    window.document.body.appendChild(container);
    const { createRoot } = await import("react-dom/client");
    const root: Root = createRoot(container as unknown as HTMLElement);
    const opened: string[] = [];
    let renders = 0;
    const render = async (route: Route) => {
        renders += 1;
        await act(async () => {
            root.render(<ViewEnvContext.Provider value={starting ? { connection: { phase: "starting" } } as never : null}>
                <ArcSourcesProvider sources={{ arc: source, todos: source, savedFilters: source }}>
                    <RoutedShell key={renders} initial={route} onOpenTask={(id) => opened.push(id)} />
                </ArcSourcesProvider>
            </ViewEnvContext.Provider>);
        });
        await settle();
    };
    async function settle() {
        for (let i = 0; i < 8; i++) {
            await act(async () => { await new Promise((resolve) => setTimeout(resolve, 5)); });
        }
    }
    cleanup = async () => {
        await act(async () => { root.unmount(); });
        // happy-dom shares HTMLElement across Windows, so the stub must not outlive this setup.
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
    const connect = () => {
        connected = true;
        const event: DesktopEvent = { type: "ready", pid: 1, socketPath: "test", buildId: null, home: dir };
        for (const listener of listeners) listener(event);
    };
    const disconnect = () => {
        connected = false;
        const event: DesktopEvent = { type: "disconnected", reason: "The host is not running." };
        for (const listener of listeners) listener(event);
    };
    const renderNodes = async (nodes: ReactNode) => {
        await act(async () => { root.render(nodes); });
    };
    const clear = async () => { await renderNodes(null); };
    return { store, source, window, container, render, renderNodes, clear, settle, opened, connect, disconnect, calls, listeners };
}

test("@core queue membership refresh only reaches the affected detail", async () => {
    const ctx = await setup();
    const { ArcDesktopProvider } = await import("../../clients/ui/src/pages/arc/ArcDesktop.tsx");
    const { QueueTaskAction } = await import("../../clients/ui/src/pages/arc/task/QueueTaskAction.tsx");
    const { notifyQueueChanged } = await import("../../clients/ui/src/pages/arc/queue-events.ts");
    const first = ctx.store.createTask({ title: "Chart" });
    const second = ctx.store.createTask({ title: "Sail" });
    await ctx.renderNodes(<ArcDesktopProvider><ArcSourcesProvider sources={{ arc: ctx.source }}>
        <QueueTaskAction taskId={first.id} /><QueueTaskAction taskId={second.id} />
    </ArcSourcesProvider></ArcDesktopProvider>);
    await ctx.settle();
    ctx.calls.length = 0;
    await act(async () => notifyQueueChanged());
    await ctx.settle();
    expect(ctx.calls.filter(call => call.name === "is_queued")).toEqual([]);
    await act(async () => notifyQueueChanged(first.id));
    await ctx.settle();
    expect(ctx.calls.filter(call => call.name === "is_queued").map(call => call.params)).toEqual([{ ref: first.id }]);
    ctx.calls.length = 0;
    const add = Array.from(ctx.container.querySelectorAll("button")).find(button => button.textContent === "Add to queue")!;
    await act(async () => add.click());
    await ctx.settle();
    expect(ctx.store.isQueued(first.id)).toBe(true);
    expect(ctx.calls.filter(call => call.name === "is_queued").map(call => call.params)).toEqual([{ ref: first.id }]);
});

test("@core an unknown queue write refreshes the affected membership without retrying", async () => {
    const ctx = await setup();
    const { ArcDesktopProvider } = await import("../../clients/ui/src/pages/arc/ArcDesktop.tsx");
    const { QueueTaskAction } = await import("../../clients/ui/src/pages/arc/task/QueueTaskAction.tsx");
    const { ArcSourceError } = await import("../../clients/ui/src/pages/arc/arc-source.ts");
    const task = ctx.store.createTask({ title: "Chart" });
    let writes = 0;
    ctx.source.enqueueTask = async (ref) => {
        writes++;
        ctx.store.enqueueTask(ref);
        throw new ArcSourceError("transport", "The outcome is unknown. Check the queue.", true);
    };
    await ctx.renderNodes(<ArcDesktopProvider><ArcSourcesProvider sources={{ arc: ctx.source }}>
        <QueueTaskAction taskId={task.id} />
    </ArcSourcesProvider></ArcDesktopProvider>);
    await ctx.settle();
    await act(async () => ctx.container.querySelector<HTMLButtonElement>("button")!.click());
    await ctx.settle();
    expect(writes).toBe(1);
    expect(ctx.container.querySelector("button")?.textContent).toBe("Remove from queue");
    expect(ctx.container.querySelector('[role="alert"]')?.textContent).toContain("outcome is unknown");
});

test("@core desktop queue moves and removes tasks through the real store", async () => {
    const ctx = await setup();
    const voyage = ctx.store.createProject({ name: "Crow voyage" });
    const first = ctx.store.createTask({ title: "Chart", project: voyage.key });
    const personal = ctx.store.createTask({ title: "Compass" });
    const second = ctx.store.createTask({ title: "Sail", project: voyage.key });
    for (const task of [first, personal, second]) ctx.store.enqueueTask(task.id);
    await ctx.renderNodes(<ArcSourcesProvider sources={{ arc: ctx.source }}>
        <RoutedShell initial={{ kind: "arcTasks" }} onOpenTask={id => ctx.opened.push(id)} onOpenTasks={() => {}} />
    </ArcSourcesProvider>);
    await ctx.settle();
    const button = (label: string) => Array.from(shownPage(ctx.container).querySelectorAll("button")).find(item => item.textContent?.trim() === label)!;
    await act(async () => frameButton(ctx.container, "Queue").click());
    await ctx.settle();
    expect(frameButton(ctx.container, "Queue").getAttribute("aria-current")).toBe("page");
    expect(shownPage(ctx.container).querySelector(".arc-work-toolbar nav")).toBeNull();
    const picker = ctx.container.querySelector<HTMLButtonElement>('button[aria-label="Project: All projects"]')!;
    await act(async () => picker.click());
    await ctx.settle();
    await act(async () => button("Crow voyage").click());
    await ctx.settle();
    await act(async () => ctx.container.querySelector<HTMLButtonElement>('button[aria-label="Move Sail up"]')!.click());
    await ctx.settle();
    expect(ctx.store.listQueue().items.map(task => task.id)).toEqual([second.id, personal.id, first.id]);
    expect(ctx.container.querySelectorAll(".arc-queue-row")).toHaveLength(2);
    await act(async () => ctx.container.querySelector<HTMLButtonElement>('button[aria-label="Remove Sail from queue"]')!.click());
    await ctx.settle();
    expect(ctx.store.listQueue().items.map(task => task.id)).toEqual([personal.id, first.id]);
    await act(async () => ctx.container.querySelector<HTMLButtonElement>(".arc-queue-task")!.click());
    expect(ctx.opened).toEqual([first.id]);
});

test("Arc page mounts release their event listeners", async () => {
    const ctx = await setup();
    const project = ctx.store.createProject({ name: "Raven voyage" });
    ctx.store.createEpic({ project: project.key, name: "Chart waters" });
    const task = ctx.store.createTask({ title: "Chart the shoals", project: project.key });
    const routes = [
        { kind: "arcTasks" },
        { kind: "arcProjects" },
        { kind: "arcTodos" },
        { kind: "arcTask", taskId: task.id },
    ] as const;
    const counts: number[] = [];
    for (let index = 0; index < 20; index += 1) {
        await ctx.render(routes[index % routes.length]!);
        counts.push(ctx.listeners.size);
        await ctx.clear();
        expect(ctx.listeners.size).toBe(0);
    }
    expect(counts).toEqual(Array.from({ length: 20 }, () => 2));
});

test("Arc visibility consumers share events until the last unmount", async () => {
    const ctx = await setup();
    function Consumer({ name }: { name: string }) {
        const source = useArcPageVisibility();
        return source ? <Snapshot name={name} source={source} /> : null;
    }
    function Snapshot({ name, source }: { name: string; source: NonNullable<ReturnType<typeof useArcPageVisibility>> }) {
        const visible = useSyncExternalStore(source.subscribe, source.getSnapshot);
        return <span data-name={name}>{String(visible)}</span>;
    }
    await ctx.renderNodes(<><Consumer name="first" /><Consumer name="second" /></>);
    expect(ctx.listeners.size).toBe(1);
    await act(async () => {
        for (const listener of ctx.listeners) listener({ type: "window_shown", shown: false });
    });
    expect(ctx.container.textContent).toBe("falsefalse");
    await ctx.renderNodes(<Consumer name="second" />);
    expect(ctx.listeners.size).toBe(1);
    await act(async () => {
        for (const listener of ctx.listeners) listener({ type: "window_shown", shown: true });
    });
    expect(ctx.container.textContent).toBe("true");
    await ctx.clear();
    expect(ctx.listeners.size).toBe(0);
});

test("project and epic task links open scoped lists and All tasks clears the scope", async () => {
    const ctx = await setup();
    const port = ctx.store.createProject({ name: "Port" });
    const survey = ctx.store.createEpic({ project: port.key, name: "Survey" });
    const harbor = ctx.store.createTask({ title: "Sound the harbor", epic: survey.key });
    const coast = ctx.store.createTask({ title: "Chart the coast", project: port.key });
    const crew = ctx.store.createTask({ title: "Count the crew" });
    function Workspace() {
        const [route, setRoute] = useState<Route>({ kind: "arcProjects" });
        return <TaskScopeContext.Provider value={(scope) => setRoute({ kind: "arcTasks", scope })}>
            <ArcSourcesProvider sources={{ arc: ctx.source }}>
                <button onClick={() => setRoute({ kind: "arcProjects" })}>Projects</button>
                <ArcShellPage route={route} visit={setRoute} onOpenTask={() => {}} onOpenTasks={() => setRoute({ kind: "arcTasks" })} />
            </ArcSourcesProvider>
        </TaskScopeContext.Provider>;
    }
    await ctx.renderNodes(<Workspace />);
    await ctx.settle();
    const click = async (name: string, selector = "button", root: ParentNode = shownPage(ctx.container)) => {
        const button = Array.from(root.querySelectorAll(selector)).find((item) => item.textContent === name)!;
        await act(async () => (button as HTMLButtonElement).click());
        await ctx.settle();
    };
    const visible = () => Array.from(shownPage(ctx.container).querySelectorAll("[data-arc-task]")).map((row) => row.getAttribute("data-arc-task")).sort();
    await click("Port");
    expect(visible()).toEqual([harbor.id, coast.id].sort());
    await click("Projects", "button", ctx.container.querySelector('nav[aria-label="Arc"]')!);
    await click("Epics", `[data-arc-project="${port.key}"] button`);
    await click("Survey");
    expect(visible()).toEqual([harbor.id]);
    await click("All tasks");
    expect(visible()).toEqual([harbor.id, coast.id, crew.id].sort());
});

test("the project and epic pages name the path they came from in their breadcrumb and back button", async () => {
    const ctx = await setup();
    const port = ctx.store.createProject({ name: "Port" });
    const survey = ctx.store.createEpic({ project: port.key, name: "Survey" });
    const show = async (route: Route) => {
        await ctx.renderNodes(<CatalogNavigation.Provider value={() => {}}>
            <ArcSourcesProvider sources={{ arc: ctx.source }}><ArcShellPage route={route} onOpenTask={() => {}} /></ArcSourcesProvider>
        </CatalogNavigation.Provider>);
        await ctx.settle();
    };
    const crumb = () => Array.from(ctx.container.querySelectorAll('nav[aria-label="Breadcrumb"]')).at(-1)!.querySelectorAll("button").values().map((item) => item.textContent).toArray();
    await show({ kind: "arcProjects", project: port.key });
    expect(crumb()).toEqual(["Arc projects"]);
    await show({ kind: "arcProjects", project: port.key, epic: survey.key });
    expect(crumb()).toEqual(["Arc projects", "Port"]);
    const back = ctx.container.querySelector(".arc-back-projects");
    expect(back?.textContent).toBe("Back to Port");
    await show({ kind: "arcProjects", project: port.key, epic: survey.key, epics: true });
    expect(crumb()).toEqual(["Arc epics"]);
    expect(ctx.container.querySelectorAll(".arc-back-projects").item(ctx.container.querySelectorAll(".arc-back-projects").length - 1).textContent).toBe("Back to Epics");
});

test("@core desktop tasks assign, filter and clear full session IDs", async () => {
    const ctx = await setup();
    const ids = ["abc12345-1000-4000-a000-000000000000", "abc12345-2000-4000-a000-000000000000"];
    const agents = ids.map((id) => ({ id, name: "Lookout" }));
    ctx.store.createTask({ title: "Keep watch", assignee: ids[1] });
    function Tasks() {
        const [route, setRoute] = useState<Route>({ kind: "arcTasks" });
        return <ViewEnvContext.Provider value={{
            connection: { phase: "attached", sessionRows: sessionRows({ agents }) }, log: new OutputLog(),
            listAgents: async () => ({ agents }), refreshSessions() {}, showMoreSessions() {}, getWorkRows: async () => ({ sessions: {} }),
        }}>
            <ArcSourcesProvider sources={{ arc: ctx.source }}>
                <button onClick={() => setRoute({ kind: "arcTasks" })}>Task list</button>
                <ArcShellPage route={route} visit={setRoute} onOpenTask={(taskId) => setRoute({ kind: "arcTask", taskId })} />
            </ArcSourcesProvider>
        </ViewEnvContext.Provider>;
    }
    await ctx.renderNodes(<Tasks />);
    await ctx.settle();
    const click = async (selector: string) => {
        const item = ctx.container.querySelector(selector);
        if (!item) throw new Error("Missing " + selector);
        await act(async () => (item as HTMLButtonElement).click());
        await ctx.settle();
    };
    const select = async (trigger: string, id: string) => {
        await click(trigger);
        await click('[role="menuitemradio"][title="' + id + '"]');
    };
    const agent = 'button[aria-label="Agent"]';
    const newTask = Array.from(ctx.container.querySelectorAll("button")).find((button) => button.textContent === "New task")!;
    await act(async () => newTask.click());
    await select("form " + agent, ids[0]!);
    const input = ctx.container.querySelector('input[aria-label="Task title"]')!;
    await act(async () => {
        Object.getOwnPropertyDescriptor(ctx.window.HTMLInputElement.prototype, "value")!.set!.call(input, "Chart the coast");
        input.dispatchEvent(new ctx.window.Event("input", { bubbles: true }));
    });
    await act(async () => input.closest("form")!.dispatchEvent(new ctx.window.Event("submit", { bubbles: true, cancelable: true })));
    await ctx.settle();
    const assigned = ctx.store.listTasks({ assignee: ids[0] }).items[0]!;
    expect(assigned.title).toBe("Chart the coast");
    expect(ctx.container.querySelector(agent)?.textContent).toContain("Lookout · abc12345-1");
    await select(agent, ids[1]!);
    expect(ctx.store.getTask(assigned.id)?.assignee).toBe(ids[1]!);
    await click(agent);
    const clear = Array.from(ctx.container.querySelectorAll('[role="menuitemradio"]')).find((item) => item.textContent === "Unassigned")!;
    await act(async () => (clear as HTMLButtonElement).click());
    await ctx.settle();
    expect(ctx.store.getTask(assigned.id)?.assignee).toBeNull();
    const back = Array.from(ctx.container.querySelectorAll("button")).find((item) => item.textContent === "Task list")!;
    await act(async () => back.click());
    await ctx.settle();
    await select(agent, ids[1]!);
    expect(ctx.container.textContent).toContain("Keep watch");
    expect(ctx.container.textContent).not.toContain("Chart the coast");
});

test("@core desktop task views open saved searches and return to all tasks", async () => {
    const ctx = await setup();
    ctx.store.createTask({ title: "Chart the shoals", status: "ready" });
    ctx.store.createTask({ title: "Mend the sails", status: "draft" });
    ctx.store.createSavedFilter({ name: "Ready to sail", filter: { status: "ready" },
        view: { layout: "list", groupBy: "status", order: "priority", properties: [] } });

    function Tasks() {
        const [route, setRoute] = useState<Route>({ kind: "arcTasks" });
        return <ArcSourcesProvider sources={{ arc: ctx.source, savedFilters: ctx.source }}>
            <ArcShellPage route={route} visit={setRoute} onOpenTasks={(savedFilterId) => setRoute({ kind: "arcTasks", savedFilterId })} onOpenTask={() => {}} />
        </ArcSourcesProvider>;
    }

    await ctx.renderNodes(<Tasks />);
    await ctx.settle();
    const button = (name: string) => Array.from(shownPage(ctx.container).querySelectorAll("button")).find((item) => item.textContent?.trim() === name)!;
    expect(button("All tasks").parentElement).toBe(button("Saved searches").parentElement?.parentElement);
    await act(async () => button("Saved searches").click());
    await act(async () => button("Ready to sail").click());
    await ctx.settle();
    expect(shownPage(ctx.container).textContent).toContain("Chart the shoals");
    expect(shownPage(ctx.container).textContent).not.toContain("Mend the sails");
    await act(async () => button("Open only").click());
    expect(button("Open only").getAttribute("aria-pressed")).toBe("true");
    await act(async () => button("All tasks").click());
    await ctx.settle();
    expect(shownPage(ctx.container).textContent).toContain("Mend the sails");
    expect(button("Open only").getAttribute("aria-pressed")).toBe("false");
});

test("@core a task list opened with a filter keeps Saved searches closed until asked", async () => {
    const ctx = await setup();
    ctx.store.createTask({ title: "Chart the shoals", status: "ready", priority: 2 });
    ctx.store.createTask({ title: "Mend the sails", status: "ready", priority: 3 });
    const savedSearchesOpen = () => shownPage(ctx.container).querySelector('[role="menu"][aria-label="Saved searches choices"]') !== null;
    const show = async (route: Route) => {
        await ctx.renderNodes(<ArcSourcesProvider key={JSON.stringify(route)} sources={{ arc: ctx.source, savedFilters: ctx.source }}>
            <ArcShellPage route={route} onOpenTasks={() => {}} onOpenTask={() => {}} />
        </ArcSourcesProvider>);
        await ctx.settle();
    };

    await show({ kind: "arcTasks", criteria: { priority: 2, openOnly: true } });
    expect(shownPage(ctx.container).textContent).toContain("Chart the shoals");
    expect(shownPage(ctx.container).textContent).not.toContain("Mend the sails");
    expect(savedSearchesOpen()).toBe(false);

    await show({ kind: "arcTasks", criteria: { priority: 2, openOnly: true }, showSaved: true });
    expect(savedSearchesOpen()).toBe(true);
});

test("live shell renders real task, filter, project, todo and detail data", async () => {
    const ctx = await setup();
    const project = ctx.store.createProject({ name: "Raven voyage" });
    const task = ctx.store.createTask({ title: "Chart the shoals", body: "Beware the reef", project: project.key, status: "ready" });
    ctx.store.createTask({ title: "Mend the sails", status: "draft" });
    ctx.store.createTodo({ title: "Polish the compass" });
    const filter = ctx.store.createSavedFilter({ name: "Ready", filter: { status: "ready" }, view: { layout: "list", groupBy: "status", order: "priority", properties: ["id"] } });
    await ctx.render({ kind: "arcTasks" });
    expect(ctx.container.textContent).toContain("Chart the shoals");
    expect(ctx.container.textContent).toContain("Mend the sails");
    await ctx.render({ kind: "arcTasks", savedFilterId: filter.id });
    expect(ctx.container.textContent).toContain("Chart the shoals");
    expect(ctx.container.textContent).not.toContain("Mend the sails");
    await ctx.render({ kind: "arcProjects" });
    expect(ctx.container.querySelector('[data-arc-project]')?.textContent).toContain("Raven voyage");
    await ctx.render({ kind: "arcTodos" });
    expect(ctx.container.textContent).toContain("Polish the compass");
    await ctx.render({ kind: "arcTask", taskId: task.id });
    expect(ctx.container.textContent).toContain("Chart the shoals");
    expect(ctx.container.textContent).toContain("Beware the reef");
});

test("@core live task and todo rows omit unset priority badges", async () => {
    const ctx = await setup();
    const taskRows = [ctx.store.createTask({ title: "Unprioritized task", status: "ready" })];
    const todoRows = [ctx.store.createTodo({ title: "Unprioritized todo" })];
    for (const priority of [1, 2, 3, 4]) {
        taskRows.push(ctx.store.createTask({ title: `Priority ${priority} task`, status: "ready", priority }));
        todoRows.push(ctx.store.createTodo({ title: `Priority ${priority} todo`, priority }));
    }
    const expectTaskBadges = () => {
        for (const [priority, task] of taskRows.entries()) {
            const row = ctx.container.querySelector(`[data-arc-task="${task.id}"]`);
            expect(row).not.toBeNull();
            if (ctx.container.querySelector('[aria-label="Board"]')) {
                expect(row?.querySelector('.arc-status[aria-label="Ready"]')).not.toBeNull();
            } else {
                expect(row?.querySelector(".arc-task-status")?.textContent).toBe("Ready");
            }
            const priorityBadges = Array.from(row?.querySelectorAll(".badge, .arc-table-priority") ?? [])
                .map((badge) => badge.textContent)
                .filter((text) => /^P\d+$/.test(text ?? ""));
            expect(priorityBadges).toEqual(priority === 0 ? [] : [`P${priority}`]);
        }
    };
    await ctx.render({ kind: "arcTasks" });
    expect(ctx.container.querySelector('[aria-label="Tasks pages"]')).toBeNull();
    expect(ctx.container.querySelector(".arc-group-summary .arc-group-chevron")).not.toBeNull();
    expectTaskBadges();
    const filter = ctx.container.querySelector('button[aria-label="Priority"]') as HTMLButtonElement;
    await act(async () => { filter.click(); });
    const priorityChoice = Array.from(ctx.container.querySelectorAll('[role="menuitemradio"]')).find((item) => item.textContent === "P2") as HTMLButtonElement;
    await act(async () => { priorityChoice.click(); });
    await ctx.settle();
    expect(ctx.container.querySelector(`[data-arc-task="${taskRows[0]!.id}"]`)).toBeNull();
    expect(ctx.container.querySelector(`[data-arc-task="${taskRows[1]!.id}"]`)).toBeNull();
    expect(ctx.container.querySelector(`[data-arc-task="${taskRows[2]!.id}"]`)).not.toBeNull();
    expect(ctx.container.querySelector(`[data-arc-task="${taskRows[3]!.id}"]`)).toBeNull();
    expect(ctx.container.querySelector(`[data-arc-task="${taskRows[4]!.id}"]`)).toBeNull();
    ctx.window.localStorage.setItem("vera.arc.display.tasks", JSON.stringify({
        layout: "board", groupBy: "status", order: "priority", properties: ["priority"],
    }));
    await ctx.render({ kind: "arcProjects" });
    await ctx.render({ kind: "arcTasks" });
    expect(ctx.container.querySelector('[aria-label="Board"]')).not.toBeNull();
    expectTaskBadges();
    expect(ctx.container.querySelector('[aria-label="Board"] .arc-board-pagination')).toBeNull();
    ctx.window.localStorage.setItem("vera.arc.display.todos", JSON.stringify({
        layout: "list", groupBy: "status", order: "priority", properties: ["priority"],
    }));
    await ctx.render({ kind: "arcTodos" });
    for (const [priority, todo] of todoRows.entries()) {
        const row = ctx.container.querySelector(`[data-arc-todo="${todo.id}"]`);
        expect(row).not.toBeNull();
        const badge = row?.querySelector(".badge");
        if (priority === 0) expect(badge).toBeNull();
        else expect(badge?.textContent).toBe(`P${priority}`);
    }
    await ctx.render({ kind: "arcTask", taskId: taskRows[0]!.id });
    const priority = ctx.container.querySelector('button[aria-label="Priority"]') as HTMLButtonElement;
    expect(priority.textContent).toBe("No priority");
    await act(async () => { priority.click(); });
    expect(ctx.container.querySelector('[role="menuitemradio"][aria-checked="true"]')?.textContent).toBe("No priority");
    await act(async () => { priority.click(); });
    await ctx.render({ kind: "arcTask", taskId: taskRows[2]!.id });
    const setPriority = ctx.container.querySelector('button[aria-label="Priority"]') as HTMLButtonElement;
    expect(setPriority.textContent).toBe("P2");
    await act(async () => { setPriority.click(); });
    expect(ctx.container.querySelector('[role="menuitemradio"][aria-checked="true"]')?.textContent).toBe("P2");
});

test("@core live metadata filters use the store and unavailable sessions stay silent", async () => {
    const ctx = await setup();
    const mine = ctx.store.createTask({ title: "My finding", status: "ready" });
    ctx.store.addComment(mine.id, { body: "A finding", commentKind: "finding" });
    ctx.store.recordSession(mine.id, "recorded-session");
    ctx.store.createTask({ title: "Session-created task", status: "ready" }, { author: { kind: "session", sessionId: "worker" } });
    ctx.window.localStorage.setItem("vera.arc.display.tasks", JSON.stringify({
        layout: "list", groupBy: "status", order: "priority", properties: ["sessions"],
    }));
    await ctx.render({ kind: "arcTasks" });
    for (const message of ["Comment kinds not loaded.", "Sessions not loaded.", "Stale status not loaded.", "Files not loaded.", "Creator not loaded."]) {
        expect(ctx.container.textContent).not.toContain(message);
    }
    const session = ctx.container.querySelector('button[aria-label="Session"]') as HTMLButtonElement | null;
    expect(session?.disabled).toBe(false);
    const stale = Array.from(ctx.container.querySelectorAll("button")).find((button) => button.textContent?.trim() === "Stale");
    expect(stale?.disabled).toBe(false);
    const row = ctx.container.querySelector(`[data-arc-task="${mine.id}"]`);
    expect(row?.querySelector(".arc-sessions")).toBeNull();
    expect(row?.textContent).not.toContain("Sessions");
    expect(ctx.calls.some((call) => call.name === "list_task_sessions")).toBe(false);

    const comment = ctx.container.querySelector('button[aria-label="Comment kind"]') as HTMLButtonElement;
    expect(comment.disabled).toBe(false);
    await act(async () => { comment.click(); });
    const finding = Array.from(ctx.container.querySelectorAll('[role="menuitemradio"]')).find((item) => item.textContent === "Finding") as HTMLButtonElement;
    await act(async () => { finding.click(); });
    await ctx.settle();
    expect(ctx.container.textContent).toContain("My finding");
    expect(ctx.container.textContent).not.toContain("Session-created task");
    expect(ctx.calls.some((call) => call.name === "list_tasks" && (call.params as { options: { commentKind?: string } }).options.commentKind === "finding")).toBe(true);

    const clear = Array.from(ctx.container.querySelectorAll("button")).find((button) => button.textContent?.trim() === "Clear");
    if (!clear) throw new Error("Clear button not found");
    await act(async () => { clear.click(); });
    await ctx.settle();
    const createdByMe = Array.from(ctx.container.querySelectorAll("button")).find((button) => button.textContent?.trim() === "Created by me");
    if (!createdByMe) throw new Error("Created by me button not found");
    expect(createdByMe.disabled).toBe(false);
    await act(async () => { createdByMe.click(); });
    await ctx.settle();
    expect(ctx.container.textContent).toContain("My finding");
    expect(ctx.container.textContent).not.toContain("Session-created task");
    expect(ctx.calls.some((call) => call.name === "list_tasks" && (call.params as { options: { createdByMe?: boolean } }).options.createdByMe === true)).toBe(true);

    const savedStale = ctx.store.createSavedFilter({
        name: "Old work", filter: { staleAfterMs: 600_000 },
        view: { layout: "list", groupBy: "status", order: "priority", properties: [] },
    });
    await ctx.render({ kind: "arcTasks", savedFilterId: savedStale.id });
    expect(ctx.container.querySelector('[role="alert"]')).toBeNull();
    expect(ctx.calls.some((call) => call.name === "list_tasks" && (call.params as { options: { staleAfterMs?: number } }).options.staleAfterMs === 600_000)).toBe(true);
    const saved = ctx.store.createSavedFilter({
        name: "Recorded session", filter: { session: "recorded-session" },
        view: { layout: "list", groupBy: "status", order: "priority", properties: ["sessions"] },
    });
    await ctx.render({ kind: "arcTasks", savedFilterId: saved.id });
    expect(ctx.container.textContent).toContain("My finding");
    expect(ctx.container.textContent).not.toContain("Session-created task");
    const savedSession = ctx.container.querySelector('button[aria-label="Session"]') as HTMLButtonElement;
    expect(savedSession.disabled).toBe(false);
    expect(savedSession.textContent).toBe("recorded-session");
    expect(ctx.calls.some((call) => call.name === "list_tasks" && (call.params as { options: { session?: string } }).options.session === "recorded-session")).toBe(true);
    ctx.window.localStorage.setItem("vera.arc.display.tasks", JSON.stringify({
        layout: "board", groupBy: "status", order: "priority", properties: ["sessions"],
    }));
    await ctx.render({ kind: "arcProjects" });
    await ctx.render({ kind: "arcTasks" });
    const boardRow = ctx.container.querySelector(`[data-arc-task="${mine.id}"]`);
    expect(boardRow).not.toBeNull();
    expect(boardRow?.textContent).not.toContain("Sessions");
    expect(boardRow?.querySelector(".arc-sessions")).toBeNull();
    expect((ctx.container.querySelector('button[aria-label="Session"]') as HTMLButtonElement).disabled).toBe(false);
    expect(ctx.calls.some((call) => call.name === "list_task_sessions")).toBe(false);
});

test("desktop Display choice menus keep the parent open and restore focus", async () => {
    const ctx = await setup();
    ctx.store.createTask({ title: "Chart the shoals", status: "ready" });
    await ctx.render({ kind: "arcTasks" });
    const display = Array.from(ctx.container.querySelectorAll("button")).find((button) => button.textContent?.trim() === "Display")!;
    await act(async () => { display.click(); });
    const dialog = ctx.container.querySelector('[role="dialog"][aria-label="Display settings"]') as HTMLElement;
    const grouping = dialog.querySelector('button[aria-label="Group by"]') as HTMLButtonElement;
    await act(async () => { grouping.click(); });
    const menu = dialog.querySelector('[role="menu"][aria-label="Group by choices"]') as HTMLElement;
    expect(menu).not.toBeNull();
    expect(ctx.window.document.activeElement?.getAttribute("aria-checked")).toBe("true");
    await act(async () => {
        ctx.window.document.activeElement?.dispatchEvent(new ctx.window.KeyboardEvent("keydown", { key: "Escape", bubbles: true }) as unknown as Event);
    });
    expect(dialog.querySelector('[role="menu"]')).toBeNull();
    expect(ctx.container.contains(dialog)).toBe(true);
    expect(ctx.window.document.activeElement).toBe(grouping);
    await act(async () => {
        grouping.dispatchEvent(new ctx.window.KeyboardEvent("keydown", { key: "Escape", bubbles: true }) as unknown as Event);
    });
    expect(ctx.container.querySelector('[role="dialog"][aria-label="Display settings"]')).toBeNull();
    expect(ctx.window.document.activeElement).toBe(display);
});

test("project-grouped task board labels groups with project names", async () => {
    const ctx = await setup();
    const project = ctx.store.createProject({ name: "Raven voyage" });
    const task = ctx.store.createTask({ title: "Chart the shoals", project: project.key, status: "ready" });
    ctx.store.createTask({ title: "Polish the telescope" });
    ctx.window.localStorage.setItem("vera.arc.display.tasks", JSON.stringify({ layout: "board", groupBy: "project", order: "priority", properties: [] }));
    await ctx.render({ kind: "arcTasks" });
    const board = ctx.container.querySelector('[aria-label="Board"]');
    expect(board?.textContent).toContain("Chart the shoals");
    expect(board?.querySelector(`[data-arc-task="${task.id}"] .arc-status`)?.getAttribute("aria-label")).toBe("Ready");
    const headings = Array.from(board?.querySelectorAll(".arc-board-heading") ?? []).map((item) => item.textContent);
    expect(headings.some((item) => item?.includes("Raven voyage"))).toBe(true);
    expect(headings.some((item) => item?.includes("General"))).toBe(true);
});

test("epic task filter, field and board use real store membership", async () => {
    const ctx = await setup();
    const firstProject = ctx.store.createProject({ name: "North voyage" });
    const secondProject = ctx.store.createProject({ name: "South voyage" });
    const first = ctx.store.createEpic({ name: "Chart waters", project: firstProject.key });
    const second = ctx.store.createEpic({ name: "Chart waters", project: secondProject.key });
    const task = ctx.store.createTask({ title: "Northern chart", epic: first.key });
    const subtask = ctx.store.createTask({ title: "Sound the shallows", parent: task.id });
    const other = ctx.store.createTask({ title: "Southern chart", epic: second.key });
    const unassigned = ctx.store.createTask({ title: "Clean the telescope" });
    await ctx.render({ kind: "arcTasks" });
    expect(ctx.container.querySelector(`[data-arc-task="${task.id}"]`)?.textContent).toContain("Chart waters");
    const openPicker = async () => {
        const trigger = ctx.container.querySelector('button[aria-label="Epic"]') as HTMLButtonElement;
        await act(async () => { trigger.click(); });
        await ctx.settle();
    };
    const choose = async (label: string) => {
        const choice = Array.from(ctx.container.querySelectorAll<HTMLButtonElement>('[role="menuitemradio"]'))
            .find((button) => button.textContent === label);
        expect(choice).toBeDefined();
        await act(async () => { choice!.click(); });
        await ctx.settle();
    };
    expect(ctx.calls.some((call) => call.name === "list_epics")).toBe(false);
    await openPicker();
    expect(ctx.container.querySelector('[role="menu"][aria-label="Epic choices"]')?.textContent).toContain("Chart waters (North voyage)");
    expect(ctx.container.querySelector('[role="menu"][aria-label="Epic choices"]')?.textContent).toContain("Chart waters (South voyage)");
    expect(ctx.container.querySelector('button[aria-label="Previous epic choices"]')).toBeNull();
    expect(ctx.container.querySelector('button[aria-label="Next epic choices"]')).toBeNull();
    await choose("Chart waters (North voyage)");
    expect(ctx.container.querySelector(`[data-arc-task="${task.id}"]`)).not.toBeNull();
    expect(ctx.container.querySelector(`[data-arc-task="${subtask.id}"]`)).not.toBeNull();
    expect(ctx.container.querySelector(`[data-arc-task="${other.id}"]`)).toBeNull();
    expect(ctx.container.querySelector(`[data-arc-task="${unassigned.id}"]`)).toBeNull();
    await openPicker();
    await choose("No epic");
    expect(ctx.container.querySelector(`[data-arc-task="${unassigned.id}"]`)).not.toBeNull();
    expect(ctx.container.querySelector(`[data-arc-task="${task.id}"]`)).toBeNull();

    ctx.window.localStorage.setItem("vera.arc.display.tasks", JSON.stringify({
        layout: "board", groupBy: "epic", order: "priority", properties: ["project", "epic"],
    }));
    await ctx.render({ kind: "arcProjects" });
    await ctx.render({ kind: "arcTasks" });
    const board = ctx.container.querySelector('[aria-label="Board"]');
    const headings = Array.from(board?.querySelectorAll(".arc-board-heading") ?? []).map((item) => item.textContent);
    expect(headings.filter((heading) => heading?.includes("Chart waters"))).toHaveLength(2);
    expect(headings.some((heading) => heading?.includes("No epic"))).toBe(true);
    expect(board?.querySelector(`[data-arc-task="${task.id}"]`)?.textContent).toContain("Chart waters");
    expect(ctx.calls.some((call) => call.name === "count_tasks" && (call.params as { groupBy: string }).groupBy === "epic")).toBe(true);

    await ctx.render({ kind: "arcTask", taskId: task.id });
    expect(ctx.container.querySelector('button[aria-label="Epic"]')?.textContent).toBe("Chart waters");
    await openPicker();
    await choose("Chart waters (South voyage)");
    expect(ctx.store.getTask(task.id)).toMatchObject({ epic: second.key, project: secondProject.key });
    expect(ctx.store.getTask(subtask.id)).toMatchObject({ epic: second.key, project: secondProject.key });
    await ctx.render({ kind: "arcTask", taskId: subtask.id });
    expect(ctx.container.querySelector('button[aria-label="Epic"]')).toBeNull();
    expect((ctx.container.querySelector('button[aria-label="Project"]') as HTMLButtonElement).disabled).toBe(true);
    expect(ctx.container.textContent).toContain("Chart waters");
    await ctx.render({ kind: "arcTask", taskId: task.id });
    await openPicker();
    await choose("No epic");
    expect(ctx.store.getTask(task.id)?.epic).toBeNull();
    expect(ctx.store.getTask(subtask.id)?.epic).toBeNull();
});

test("epic filter pages through choices without losing its selection", async () => {
    const ctx = await setup();
    const project = ctx.store.createProject({ name: "Long voyage" });
    const epics = Array.from({ length: 55 }, (_, index) => ctx.store.createEpic({
        project: project.key,
        name: `Chart ${String(index).padStart(2, "0")}`,
    }));
    await ctx.render({ kind: "arcTasks" });
    const trigger = ctx.container.querySelector('button[aria-label="Epic"]') as HTMLButtonElement;
    const open = async () => { await act(async () => { trigger.click(); }); await ctx.settle(); };
    const choose = async (label: string) => {
        const choice = Array.from(ctx.container.querySelectorAll<HTMLButtonElement>('[role="menuitemradio"]'))
            .find((button) => button.textContent === label);
        expect(choice).toBeDefined();
        await act(async () => { choice!.click(); });
        await ctx.settle();
    };
    await open();
    expect((ctx.container.querySelector('button[aria-label="Previous epic choices"]') as HTMLButtonElement).disabled).toBe(true);
    expect((ctx.container.querySelector('button[aria-label="Next epic choices"]') as HTMLButtonElement).disabled).toBe(false);
    expect(ctx.container.textContent).toContain("Chart 54 (Long voyage)");
    expect(ctx.container.textContent).not.toContain("Chart 00 (Long voyage)");
    await choose("Chart 54 (Long voyage)");
    expect(trigger.textContent).toBe("Chart 54");
    expect(trigger.title).toBe("Chart 54 (Long voyage)");
    await open();
    await act(async () => { (ctx.container.querySelector('button[aria-label="Next epic choices"]') as HTMLButtonElement).click(); });
    await ctx.settle();
    expect(trigger.textContent).toBe("Chart 54");
    expect(trigger.title).toBe("Chart 54 (Long voyage)");
    expect(ctx.container.querySelector('[role="menuitemradio"][aria-checked="true"]')?.textContent).toBe("Chart 54 (Long voyage)");
    expect(ctx.container.textContent).toContain("Chart 00 (Long voyage)");
    expect((ctx.container.querySelector('button[aria-label="Previous epic choices"]') as HTMLButtonElement).disabled).toBe(false);
    expect((ctx.container.querySelector('button[aria-label="Next epic choices"]') as HTMLButtonElement).disabled).toBe(true);
    await choose("Chart 00 (Long voyage)");
    expect(trigger.textContent).toBe("Chart 00");
    expect(trigger.title).toBe("Chart 00 (Long voyage)");
    await open();
    await act(async () => { (ctx.container.querySelector('button[aria-label="Previous epic choices"]') as HTMLButtonElement).click(); });
    await ctx.settle();
    expect(ctx.container.querySelector('[role="menuitemradio"][aria-checked="true"]')?.textContent).toBe("Chart 00 (Long voyage)");
    expect(ctx.container.textContent).toContain("Chart 54 (Long voyage)");
    const menu = ctx.container.querySelector('[role="menu"][aria-label="Epic choices"]') as HTMLElement;
    const choices = Array.from(menu.querySelectorAll('[role="menuitemradio"]'));
    const lastChoice = choices.at(-1) as HTMLElement;
    await act(async () => { lastChoice.focus(); });
    await act(async () => { lastChoice.dispatchEvent(new ctx.window.KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true }) as unknown as Event); });
    expect(["Previous epic choices", "Next epic choices"]).toContain(ctx.window.document.activeElement?.getAttribute("aria-label"));
    for (let index = 0; index < 2 && ctx.window.document.activeElement?.textContent !== "All epics"; index++) {
        await act(async () => { ctx.window.document.activeElement?.dispatchEvent(new ctx.window.KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true }) as unknown as Event); });
    }
    expect(ctx.window.document.activeElement?.textContent).toBe("All epics");
    await act(async () => { menu.dispatchEvent(new ctx.window.KeyboardEvent("keydown", { key: "Escape", bubbles: true }) as unknown as Event); });
    expect(ctx.container.querySelector('[role="menu"][aria-label="Epic choices"]')).toBeNull();
    expect(ctx.window.document.activeElement).toBe(trigger);
    expect(epics).toHaveLength(55);
});

test("board refresh retains the column when its label changes", async () => {
    let label: string | null = "Raven voyage";
    const board = new ArcBoardController({
        filter: {},
        count: async () => ({ groups: [{ key: 1, count: 1, label }], nextCursor: null }),
        list: async () => ({ items: [], nextCursor: null }),
        groupQuery: (_, key: number) => key,
        samePage: () => true,
        sameError: Object.is,
        visibility: { isVisible: () => true, subscribe: () => () => {} },
    });
    try {
        board.start();
        for (let index = 0; index < 20; index += 1) await Promise.resolve();
        board.setVisible([1], { key: 1 });
        for (let index = 0; index < 20; index += 1) await Promise.resolve();
        const first = board.getState().columns[0];
        expect(first?.controller).not.toBeNull();
        expect(first?.label).toBe("Raven voyage");
        label = "Raven return";
        board.refreshNow();
        for (let index = 0; index < 20; index += 1) await Promise.resolve();
        expect(board.getState().columns[0]?.label).toBe("Raven return");
        expect(board.getState().columns[0]?.controller).toBe(first?.controller);
        label = null;
        board.refreshNow();
        for (let index = 0; index < 20; index += 1) await Promise.resolve();
        expect(board.getState().columns[0]?.label).toBeNull();
    } finally {
        board.dispose();
    }
});

test("creation forms update the task list, project board and todos", async () => {
    const ctx = await setup();
    await ctx.render({ kind: "arcTasks" });
    const click = async (label: string) => {
        const button = Array.from(ctx.container.querySelectorAll("button")).find((item) => item.textContent?.trim() === label);
        if (!button) throw new Error(`Button not found: ${label}`);
        await act(async () => { button.click(); });
        await ctx.settle();
    };
    const submit = async (label: string, value: string) => {
        const input = ctx.container.querySelector(`input[aria-label="${label}"]`) as HTMLInputElement | null;
        if (!input) throw new Error(`Input not found: ${label}`);
        await act(async () => {
            const setter = Object.getOwnPropertyDescriptor(ctx.window.HTMLInputElement.prototype, "value")?.set;
            setter?.call(input, value);
            input.dispatchEvent(new ctx.window.Event("input", { bubbles: true }) as unknown as Event);
        });
        const form = input.closest("form");
        if (!form) throw new Error("Form not found");
        await act(async () => { form.dispatchEvent(new ctx.window.Event("submit", { bubbles: true, cancelable: true }) as unknown as Event); });
        await ctx.settle();
    };
    await click("New task");
    await submit("Task title", "Raise the anchor");
    expect(ctx.opened).toHaveLength(1);
    expect(ctx.container.textContent).toContain("Raise the anchor");
    await ctx.render({ kind: "arcProjects" });
    await ctx.render({ kind: "arcTasks" });
    expect(ctx.container.textContent).toContain("Raise the anchor");
    await ctx.render({ kind: "arcProjects" });
    await click("New project");
    await submit("Project name", "Northward voyage");
    expect(ctx.container.querySelector('[data-arc-project]')?.textContent).toContain("Northward voyage");
    await ctx.render({ kind: "arcTodos" });
    await submit("Add a todo", "Check the compass");
    expect(ctx.container.textContent).toContain("Check the compass");
    await ctx.render({ kind: "arcTasks" });
    await ctx.render({ kind: "arcTodos" });
    expect(ctx.container.textContent).toContain("Check the compass");
});

test("cancelling New project gives focus back to its button", async () => {
    const ctx = await setup();
    await ctx.render({ kind: "arcProjects" });
    const button = (label: string) => Array.from(ctx.container.querySelectorAll("button")).find((item) => item.textContent?.trim() === label)!;
    await act(async () => { button("New project").focus(); button("New project").click(); });
    expect(ctx.window.document.activeElement?.getAttribute("aria-label")).toBe("Project name");
    await act(async () => { button("Cancel").click(); });
    expect(ctx.window.document.activeElement?.textContent).toBe("New project");
});

test("an uncertain task creation refresh reports progress and the loaded results", async () => {
    const ctx = await setup();
    ctx.window.localStorage.setItem("vera.arc.display.tasks", JSON.stringify({ layout: "list", groupBy: "status", order: "priority", properties: [] }));
    ctx.source.taskCreate.createTask = async (input) => {
        ctx.store.createTask(input);
        return { ok: false, code: "transport", message: "Disconnected" };
    };
    await ctx.render({ kind: "arcTasks" });
    const create = Array.from(ctx.container.querySelectorAll("button")).find((button) => button.textContent?.trim() === "New task")!;
    await act(async () => { create.click(); });
    const input = ctx.container.querySelector('input[aria-label="Task title"]') as HTMLInputElement;
    await act(async () => {
        Object.getOwnPropertyDescriptor(ctx.window.HTMLInputElement.prototype, "value")?.set?.call(input, "Maybe created");
        input.dispatchEvent(new ctx.window.Event("input", { bubbles: true }) as unknown as Event);
        input.closest("form")!.dispatchEvent(new ctx.window.Event("submit", { bubbles: true, cancelable: true }) as unknown as Event);
    });
    await ctx.settle();
    expect(ctx.container.textContent).toContain("may have been created");
    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    const load = ctx.source.loadTasks;
    ctx.source.loadTasks = async (request) => { await gate; return load(request); };
    const refresh = Array.from(ctx.container.querySelectorAll("button")).find((button) => button.textContent?.trim() === "Refresh")!;
    await act(async () => { refresh.click(); });
    expect(ctx.container.textContent).toContain("Refreshing...");
    expect(refresh.disabled).toBe(true);
    await act(async () => { release(); });
    await ctx.settle();
    expect(ctx.container.textContent).toContain("Tasks found on this page: 1.");
    expect(input.value).toBe("Maybe created");
});

test("an uncertain project creation refresh reports progress and the loaded results", async () => {
    const ctx = await setup();
    ctx.window.localStorage.setItem("vera.arc.display.projects", JSON.stringify({ layout: "list", groupBy: "status", order: "priority", properties: [] }));
    ctx.source.projectCreate.createProject = async (input) => {
        ctx.store.createProject(input);
        return { ok: false, code: "transport", message: "Disconnected" };
    };
    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    let block = false;
    const load = ctx.source.loadProjects;
    ctx.source.loadProjects = async (request) => { if (block) await gate; return load(request); };
    await ctx.render({ kind: "arcProjects" });
    const create = Array.from(ctx.container.querySelectorAll("button")).find((button) => button.textContent?.trim() === "New project")!;
    await act(async () => { create.click(); });
    const input = ctx.container.querySelector('input[aria-label="Project name"]') as HTMLInputElement;
    await act(async () => {
        Object.getOwnPropertyDescriptor(ctx.window.HTMLInputElement.prototype, "value")?.set?.call(input, "Maybe created");
        input.dispatchEvent(new ctx.window.Event("input", { bubbles: true }) as unknown as Event);
        input.closest("form")!.dispatchEvent(new ctx.window.Event("submit", { bubbles: true, cancelable: true }) as unknown as Event);
    });
    await ctx.settle();
    expect(ctx.container.textContent).toContain("may have been created");
    block = true;
    const refresh = Array.from(ctx.container.querySelectorAll("button")).find((button) => button.textContent?.trim() === "Refresh")!;
    await act(async () => { refresh.click(); });
    expect(ctx.container.textContent).toContain("Refreshing...");
    expect(refresh.disabled).toBe(true);
    await act(async () => { release(); });
    await ctx.settle();
    expect(ctx.container.textContent).toContain("Projects found on this page: 2.");
    expect(input.value).toBe("Maybe created");
});

test("a duplicate project name stays in the form with a specific alert", async () => {
    const ctx = await setup();
    ctx.store.createProject({ name: "Northward voyage" });
    await ctx.render({ kind: "arcProjects" });
    const newProject = Array.from(ctx.container.querySelectorAll("button")).find((button) => button.textContent?.trim() === "New project")!;
    await act(async () => { newProject.click(); });
    const input = ctx.container.querySelector('input[aria-label="Project name"]') as HTMLInputElement;
    await act(async () => {
        Object.getOwnPropertyDescriptor(ctx.window.HTMLInputElement.prototype, "value")?.set?.call(input, "Northward voyage");
        input.dispatchEvent(new ctx.window.Event("input", { bubbles: true }) as unknown as Event);
    });
    await act(async () => { input.closest("form")!.dispatchEvent(new ctx.window.Event("submit", { bubbles: true, cancelable: true }) as unknown as Event); });
    await ctx.settle();
    expect(input.value).toBe("Northward voyage");
    expect(ctx.container.querySelector('[role="alert"]')?.textContent).toContain('A project named "Northward voyage" already exists.');
});

test("pending status retains each route's loading text", async () => {
    const ctx = await setup(false, true, true);
    const routes = [
        { route: { kind: "arcTasks" }, heading: "Tasks", message: "Tasks not loaded." },
        { route: { kind: "arcTasks", savedFilterId: 1 }, heading: "Tasks", message: "Loading saved filter..." },
        { route: { kind: "arcProjects" }, heading: "Projects", message: "Projects not loaded." },
        { route: { kind: "arcTodos" }, heading: "Todos", message: "Todos not loaded." },
        { route: { kind: "arcTask", taskId: "ship-1" }, heading: "Task", message: "Task data is not loaded." },
    ] as const;
    for (const { route, heading, message } of routes) {
        await ctx.render(route);
        expect(pageHeading(ctx.container)).toBe(heading);
        expect(ctx.container.querySelector('[role="status"]')?.textContent).toBe(message);
    }
});

test("a starting host does not show a premature unavailable error", async () => {
    const ctx = await setup(false, false, false, true);
    await ctx.render({ kind: "arcTasks" });
    expect(ctx.container.textContent).toContain("Starting the host...");
    expect(ctx.container.textContent).not.toContain("The host is not running.");
});

test("unavailable status shows its reason once on each route", async () => {
    const ctx = await setup(true);
    for (const route of [
        { kind: "arcTasks" },
        { kind: "arcTasks", savedFilterId: 1 },
        { kind: "arcProjects" },
        { kind: "arcTodos" },
        { kind: "arcTask", taskId: "ship-1" },
    ] as const) {
        await ctx.render(route);
        expect(ctx.container.textContent?.match(/Arc store is unavailable/g)).toHaveLength(1);
    }
});

test("an unsaved task draft survives a host disconnect and reconnect", async () => {
    const ctx = await setup();
    const task = ctx.store.createTask({ title: "Chart the shoals", body: "Original" });
    await ctx.render({ kind: "arcTask", taskId: task.id });
    expect(editorView(ctx.container, "Task body")).toBeNull();
    const editBody = Array.from(ctx.container.querySelectorAll("button")).find((button) => button.textContent === "Edit description")!;
    await act(async () => editBody.click());
    const input = await waitForEditor(ctx.container, "Task body");
    await setEditorText(input, "Unsaved draft");
    expect(ctx.container.textContent).toContain("Unsaved changes");
    await act(async () => { ctx.disconnect(); });
    expect(ctx.container.textContent).toContain("The host is not running.");
    expect(input.dom.closest("[hidden]")).not.toBeNull();
    await act(async () => { ctx.connect(); });
    await ctx.settle();
    expect(editorView(ctx.container, "Task body")).toBe(input);
    expect(input.state.doc.toString()).toBe("Unsaved draft");
    expect(input.dom.closest("[hidden]")).toBeNull();
});

async function expectEpicDraftSurvives(layout: "list" | "board", mode: "create" | "rename") {
    const ctx = await setup();
    const project = ctx.store.createProject({ name: "Raven voyage" });
    const epic = ctx.store.createEpic({ project: project.key, name: "Chart waters" });
    ctx.window.localStorage.setItem("vera.arc.display.projects", JSON.stringify({ layout, groupBy: "status", order: "priority", properties: [] }));
    await ctx.render({ kind: "arcProjects" });
    const card = ctx.container.querySelector(`[data-arc-project="${project.key}"]`)!;
    const epics = Array.from(card.querySelectorAll("button")).find((button) => button.textContent?.trim() === "Epics")!;
    await act(async () => { epics.click(); });
    await ctx.settle();
    const opener = mode === "create"
        ? Array.from(card.querySelectorAll("button")).find((button) => button.textContent?.trim() === "New epic")!
        : card.querySelector<HTMLButtonElement>(`[data-arc-epic="${epic.key}"] [data-arc-epic-action="rename"]`)!;
    await act(async () => { opener.click(); });
    const input = card.querySelector('input[aria-label="Epic name"]') as HTMLInputElement;
    const rect = ctx.window.HTMLElement.prototype.getBoundingClientRect;
    ctx.window.HTMLElement.prototype.getBoundingClientRect = function () {
        if (this.closest("[hidden]")) return { x: 0, y: 0, left: 0, top: 0, right: 0, bottom: 0, width: 0, height: 0, toJSON: () => ({}) };
        return rect.call(this);
    };
    await act(async () => {
        Object.getOwnPropertyDescriptor(ctx.window.HTMLInputElement.prototype, "value")?.set?.call(input, "Voyage draft");
        input.dispatchEvent(new ctx.window.Event("input", { bubbles: true }) as unknown as Event);
        ctx.disconnect();
    });
    await ctx.settle();
    expect(ctx.container.textContent).toContain("The host is not running.");
    expect(epics.getAttribute("aria-expanded")).toBe("true");
    expect(input.closest("[hidden]")).not.toBeNull();
    expect(input.value).toBe("Voyage draft");
    const board = ctx.container.querySelector(".arc-board");
    if (board) {
        await act(async () => { board.dispatchEvent(new ctx.window.Event("scroll")); });
        await ctx.settle();
    }
    await act(async () => { ctx.connect(); });
    if (board) {
        await act(async () => { board.dispatchEvent(new ctx.window.Event("scroll")); });
    }
    await ctx.settle();
    expect(epics.getAttribute("aria-expanded")).toBe("true");
    expect(ctx.container.querySelector('input[aria-label="Epic name"]')).toBe(input);
    expect(input.closest("[hidden]")).toBeNull();
    expect(input.value).toBe("Voyage draft");
}

for (const layout of ["list", "board"] as const) {
    for (const mode of ["create", "rename"] as const) {
        test(`an epic ${mode} draft survives a host reconnect in the project ${layout}`, async () => {
            await expectEpicDraftSurvives(layout, mode);
        });
    }
}

test("projects and todos reload when the host reconnects", async () => {
    const ctx = await setup();
    ctx.window.localStorage.setItem("vera.arc.display.projects", JSON.stringify({ layout: "list", groupBy: "status", order: "priority", properties: [] }));
    for (const kind of ["arcProjects", "arcTodos"] as const) {
        await ctx.render({ kind });
        await act(async () => { ctx.disconnect(); });
        if (kind === "arcProjects") ctx.store.createProject({ name: "New on reconnect" });
        else ctx.store.createTodo({ title: "New todo on reconnect" });
        await act(async () => { ctx.connect(); });
        await ctx.settle();
        expect(ctx.container.textContent).toContain(kind === "arcProjects" ? "New on reconnect" : "New todo on reconnect");
    }
});

test("body conflict shows one warning and archive protects the draft", async () => {
    const ctx = await setup();
    const task = ctx.store.createTask({ title: "Chart the shoals", body: "Original" });
    await ctx.render({ kind: "arcTask", taskId: task.id });
    expect(editorView(ctx.container, "Task body")).toBeNull();
    const editBody = Array.from(ctx.container.querySelectorAll("button")).find((button) => button.textContent === "Edit description")!;
    await act(async () => editBody.click());
    const input = await waitForEditor(ctx.container, "Task body");
    await setEditorText(input, "My draft");
    ctx.store.updateTask(task.id, { body: "Changed elsewhere" });
    const button = (label: string) => Array.from(ctx.container.querySelectorAll("button")).find((item) => item.textContent?.trim() === label)!;
    await act(async () => { button("Save").click(); });
    await ctx.settle();
    expect(ctx.container.querySelectorAll('[role="alert"]')).toHaveLength(1);
    expect(input.state.doc.toString()).toBe("My draft");
    const trigger = ctx.container.querySelector('button[aria-label="Task menu"]') as HTMLButtonElement;
    const openTaskMenu = async () => {
        await act(async () => { trigger.click(); });
    };
    const archive = () => Array.from(ctx.window.document.querySelectorAll('[role="menuitem"]'))
        .find((item) => item.textContent?.trim() === "Archive") as HTMLElement;
    await openTaskMenu();
    const menu = ctx.window.document.querySelector('[role="menu"]') as HTMLElement;
    expect(menu.className).toBe("menu");
    expect(ctx.window.document.activeElement).toBe(menu);
    expect(menu.querySelector('[role="menuitem"][data-focused="true"]')?.textContent).toBe("Copy ID");
    await act(async () => { menu.dispatchEvent(new ctx.window.KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true })); });
    expect(menu.querySelector('[role="menuitem"][data-focused="true"]')?.textContent).toBe("Archive");
    await act(async () => { menu.dispatchEvent(new ctx.window.KeyboardEvent("keydown", { key: "Escape", bubbles: true })); });
    expect(ctx.window.document.activeElement).toBe(trigger);
    await openTaskMenu();
    await act(async () => { archive().click(); });
    expect(ctx.store.getTask(task.id)?.archivedAt).toBeNull();
    expect(ctx.container.textContent).toContain("Keep editing");
    await act(async () => { button("Keep editing").click(); });
    expect(input.state.doc.toString()).toBe("My draft");
    await openTaskMenu();
    await act(async () => { archive().click(); });
    await act(async () => { button("Discard changes").click(); });
    await ctx.settle();
    expect(ctx.store.getTask(task.id)?.archivedAt).not.toBeNull();
});

test("a failed body conflict reload shows one error and keeps the draft visible", async () => {
    const ctx = await setup();
    const task = ctx.store.createTask({ title: "Chart the shoals", body: "Original" });
    await ctx.render({ kind: "arcTask", taskId: task.id });
    expect(editorView(ctx.container, "Task body")).toBeNull();
    const editBody = Array.from(ctx.container.querySelectorAll("button")).find((button) => button.textContent === "Edit description")!;
    await act(async () => editBody.click());
    const input = await waitForEditor(ctx.container, "Task body");
    await setEditorText(input, "My draft");
    ctx.store.updateTask(task.id, { body: "Changed elsewhere" });
    ctx.source.getTask = async () => { throw new Error("Read unavailable"); };
    const save = Array.from(ctx.container.querySelectorAll("button")).find((item) => item.textContent?.trim() === "Save")!;
    await act(async () => { save.click(); });
    await ctx.settle();
    expect(ctx.container.querySelectorAll('[role="alert"]')).toHaveLength(1);
    expect(ctx.container.textContent).toContain("latest version could not be loaded");
    expect(input.state.doc.toString()).toBe("My draft");
    expect(input.dom.closest("[hidden]")).toBeNull();
});

test("task text filters query after typing pauses", async () => {
    const ctx = await setup();
    ctx.store.createTask({ title: "Chart the shoals", topic: "sailing" });
    await ctx.render({ kind: "arcTasks" });
    const calls = () => ctx.calls.filter((call) => call.name === "list_tasks").length;
    const before = calls();
    for (const [label, value] of [["Search tasks", "Chart"], ["Topic", "sailing"]]) {
        const input = ctx.container.querySelector(`input[aria-label="${label}"]`) as HTMLInputElement;
        await act(async () => {
            Object.getOwnPropertyDescriptor(ctx.window.HTMLInputElement.prototype, "value")?.set?.call(input, value);
            input.dispatchEvent(new ctx.window.Event("input", { bubbles: true }) as unknown as Event);
        });
    }
    expect(calls()).toBe(before);
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 300)); });
    await ctx.settle();
    expect(calls()).toBe(before + 1);
    expect(ctx.container.textContent).toContain("Chart the shoals");
});

test("new task creation and cancellation preserve appropriate focus", async () => {
    const ctx = await setup();
    let finish!: () => void;
    const source = {
        ...ctx.source,
        taskCreate: {
            ...ctx.source.taskCreate,
            createTask: async () => new Promise<{ ok: true; result: ReturnType<typeof ctx.store.createTask> }>((resolve) => {
                finish = () => resolve({ ok: true, result: ctx.store.createTask({ title: "Chart the shoals" }) });
            }),
        },
    };
    function Harness() {
        const [route, setRoute] = useState<Route>({ kind: "arcTasks" });
        return <><button type="button">Outside Arc</button><ArcSourcesProvider sources={{ arc: source }}>
            <ArcShellPage route={route} visit={setRoute} onOpenTask={(id) => setRoute({ kind: "arcTask", taskId: id })} />
        </ArcSourcesProvider><button type="button" onClick={() => setRoute({ kind: "arcTasks" })}>Back to tasks</button></>;
    }
    await ctx.renderNodes(<Harness />);
    await ctx.settle();
    const button = (label: string) => [...ctx.container.querySelectorAll("button")].find((item) => item.textContent === label)!;
    const start = async () => {
        await act(async () => { button("New task").click(); });
        const input = ctx.container.querySelector('input[aria-label="Task title"]')!;
        await act(async () => {
            Object.getOwnPropertyDescriptor(ctx.window.HTMLInputElement.prototype, "value")!.set!.call(input, "Chart the shoals");
            input.dispatchEvent(new ctx.window.Event("input", { bubbles: true }));
            input.focus();
            input.closest("form")!.dispatchEvent(new ctx.window.Event("submit", { bubbles: true, cancelable: true }));
        });
        await act(async () => {});
    };
    await act(async () => { button("New task").click(); });
    await act(async () => { button("Cancel").focus(); button("Cancel").click(); });
    expect(ctx.window.document.activeElement).toBe(button("New task"));
    await start();
    await act(async () => { finish(); });
    await ctx.settle();
    expect(ctx.window.document.activeElement).toBe(ctx.container.querySelector("main"));
    await act(async () => { button("Back to tasks").click(); });
    await ctx.settle();
    await start();
    const outside = button("Outside Arc");
    await act(async () => { outside.focus(); });
    await act(async () => { finish(); });
    await ctx.settle();
    expect(ctx.window.document.activeElement).toBe(outside);
    await act(async () => { button("Back to tasks").click(); });
    await ctx.settle();
    await act(async () => { outside.focus(); (ctx.container.querySelector("[data-arc-task]") as HTMLButtonElement).click(); });
    await ctx.settle();
    expect(ctx.window.document.activeElement).toBe(outside);
});

test("the shell recovers when the host attaches after its first status request", async () => {
    const ctx = await setup(false, false);
    ctx.store.createTask({ title: "Chart the shoals" });
    await ctx.render({ kind: "arcTasks" });
    expect(ctx.container.textContent).toContain("The host is not running.");
    await act(async () => { ctx.connect(); });
    await ctx.settle();
    expect(ctx.container.textContent).toContain("Chart the shoals");
    expect(ctx.container.textContent).not.toContain("The host is not running.");
});

test("@core task properties save and clear a stored topic", async () => {
    const ctx = await setup();
    const task = ctx.store.createTask({ title: "Chart the harbor", topic: "Survey" });
    await ctx.render({ kind: "arcTask", taskId: task.id });
    for (const next of ["Soundings", ""]) {
        await act(async () => ctx.container.querySelector<HTMLButtonElement>('button[aria-label="Edit topic"]')!.click());
        const input = ctx.container.querySelector<HTMLInputElement>('input[aria-label="Task topic"]')!;
        await act(async () => {
            Object.getOwnPropertyDescriptor(ctx.window.HTMLInputElement.prototype, "value")!.set!.call(input, next);
            input.dispatchEvent(new ctx.window.Event("input", { bubbles: true }));
        });
        await act(async () => { input.closest("form")!.dispatchEvent(new ctx.window.Event("submit", { bubbles: true, cancelable: true })); });
        await ctx.settle();
        expect(ctx.store.getTask(task.id)?.topic).toBe(next);
    }
});

test("Recent reads ten matching tasks in update order and opens a row", async () => {
    const ctx = await setup();
    const tasks = Array.from({ length: 13 }, (_, index) => ctx.store.createTask({ title: `Review ${index}`, status: "ready" }));
    ctx.store.createTask({ title: "Draft outside filter", status: "draft" });
    const expected = () => ctx.store.listTasks({ status: "ready", order: "recently_updated", limit: 10 }).items.map((task) => task.id);
    await ctx.renderNodes(<ArcSourcesProvider sources={{ arc: ctx.source }}>
        <RoutedShell initial={{ kind: "arcTasks", recent: true, criteria: { status: "ready" } }}
            onOpenTask={(id) => ctx.opened.push(id)} onOpenTasks={() => {}} />
    </ArcSourcesProvider>);
    await ctx.settle();
    const rows = () => Array.from(ctx.container.querySelectorAll<HTMLButtonElement>(".arc-recent-row"));
    const ids = () => rows().map((row) => row.dataset.arcTask);
    expect(ids()).toEqual(expected());
    expect(ids()).toHaveLength(10);
    expect(ctx.container.querySelector('.arc-task-foot')?.textContent).toContain('10 of 14 tasks');
    const older = tasks.find((task) => !ids().includes(task.id))!;
    ctx.store.updateTask(older.id, { title: "Updated review" });
    await act(async () => { ctx.window.document.dispatchEvent(new ctx.window.Event("arc-record-closed")); });
    await ctx.settle();
    expect(ids()).toEqual(expected());
    expect(ids()[0]).toBe(older.id);
    await act(async () => { rows()[0]!.click(); });
    expect(ctx.opened).toEqual([older.id]);
    expect(ctx.container.querySelector('[aria-label="Tasks pages"]')).toBeNull();
});

const QUEUE_DRAG_TYPE = "application/x-vera-arc-queue";

function queueTransfer() {
    const data = new Map<string, string>();
    const dragImages: Element[] = [];
    return {
        types: [QUEUE_DRAG_TYPE], effectAllowed: "", dropEffect: "", dragImages,
        setData: (type: string, value: string) => { data.set(type, value); },
        getData: (type: string) => data.get(type) ?? "",
        setDragImage: (node: Element) => { dragImages.push(node); },
    };
}

async function queueDrag(ctx: Awaited<ReturnType<typeof setup>>, element: Element, type: string,
    dataTransfer: ReturnType<typeof queueTransfer>, clientY = 0, clientX = 0) {
    const event = new ctx.window.Event(type, { bubbles: true, cancelable: true });
    Object.defineProperties(event, {
        dataTransfer: { value: dataTransfer },
        clientY: { value: clientY },
        clientX: { value: clientX },
    });
    await act(async () => { element.dispatchEvent(event); });
    return event;
}

async function queueWindowEvent(ctx: Awaited<ReturnType<typeof setup>>, type: string) {
    await act(async () => {
        ctx.window.dispatchEvent(new ctx.window.Event(type, { bubbles: true, cancelable: true }));
    });
}

function setRowRects(ctx: Awaited<ReturnType<typeof setup>>) {
    const rows = Array.from(ctx.container.querySelectorAll<HTMLElement>(".arc-queue-row"));
    rows.forEach((row, index) => {
        row.getBoundingClientRect = () => ({
            x: 0, y: index * 40, top: index * 40, bottom: index * 40 + 40, left: 0, right: 1000,
            width: 1000, height: 40, toJSON: () => ({}),
        }) as DOMRect;
    });
    return rows;
}

test("@core desktop queue reorders by dragging a grip to either half of another row", async () => {
    const ctx = await setup();
    const first = ctx.store.createTask({ title: "Chart" });
    const second = ctx.store.createTask({ title: "Sail" });
    const third = ctx.store.createTask({ title: "Compass" });
    for (const task of [first, second, third]) ctx.store.enqueueTask(task.id);
    await ctx.renderNodes(<ArcSourcesProvider sources={{ arc: ctx.source }}>
        <RoutedShell initial={{ kind: "arcTasks" }} onOpenTask={() => {}} onOpenTasks={() => {}} />
    </ArcSourcesProvider>);
    await ctx.settle();
    const button = (label: string) => Array.from(ctx.container.querySelectorAll("button")).find(item => item.textContent?.trim() === label)!;
    await act(async () => button("Queue").click());
    await ctx.settle();
    const chartGrip = ctx.container.querySelector<HTMLButtonElement>('button[aria-label="Drag Chart to reorder"]')!;
    expect(chartGrip).not.toBeNull();
    expect(chartGrip.tabIndex).toBe(-1);
    ctx.calls.length = 0;

    let rows = setRowRects(ctx);
    const transfer = queueTransfer();
    await queueDrag(ctx, rows[1]!.querySelector(".arc-queue-grip")!, "dragstart", transfer);
    expect(transfer.dragImages).toEqual([rows[1]]);
    await queueDrag(ctx, rows[0]!, "dragover", transfer, 10);
    expect(rows[0]!.getAttribute("data-drop")).toBe("before");
    await queueDrag(ctx, rows[0]!, "drop", transfer, 10);
    await ctx.settle();
    expect(ctx.store.listQueue().items.map(task => task.id)).toEqual([second.id, first.id, third.id]);
    expect(ctx.calls.filter(call => call.name === "move_queue_task_to").map(call => call.params)).toEqual([
        { ref: second.id, target: first.id, placement: "before" },
    ]);

    const lower = setRowRects(ctx);
    const nextTransfer = queueTransfer();
    await queueDrag(ctx, lower[1]!.querySelector(".arc-queue-grip")!, "dragstart", nextTransfer);
    await queueDrag(ctx, lower[2]!, "dragover", nextTransfer, 110);
    expect(lower[2]!.getAttribute("data-drop")).toBe("after");
    await queueDrag(ctx, lower[2]!, "drop", nextTransfer, 110);
    await ctx.settle();
    expect(ctx.store.listQueue().items.map(task => task.id)).toEqual([second.id, third.id, first.id]);
    expect(ctx.calls.filter(call => call.name === "move_queue_task_to").at(-1)?.params).toEqual({
        ref: first.id, target: third.id, placement: "after",
    });

    ctx.calls.length = 0;
    rows = setRowRects(ctx);
    const selfTransfer = queueTransfer();
    await queueDrag(ctx, rows[0]!.querySelector(".arc-queue-grip")!, "dragstart", selfTransfer);
    await queueDrag(ctx, rows[0]!, "dragover", selfTransfer, 10);
    await queueDrag(ctx, rows[0]!, "drop", selfTransfer, 10);
    await ctx.settle();
    expect(ctx.store.listQueue().items.map(task => task.id)).toEqual([second.id, third.id, first.id]);
    const placeTransfer = queueTransfer();
    await queueDrag(ctx, rows[0]!.querySelector(".arc-queue-grip")!, "dragstart", placeTransfer);
    await queueDrag(ctx, rows[1]!, "dragover", placeTransfer, 50);
    await queueDrag(ctx, rows[1]!, "drop", placeTransfer, 50);
    await ctx.settle();
    expect(ctx.store.listQueue().items.map(task => task.id)).toEqual([second.id, third.id, first.id]);
    expect(ctx.calls.filter(call => call.name === "move_queue_task_to")).toEqual([]);
    expect(rows[1]!.getAttribute("data-drop")).toBeNull();

    ctx.calls.length = 0;
    rows = setRowRects(ctx);
    const startTransfer = queueTransfer();
    await queueDrag(ctx, rows[1]!.querySelector(".arc-queue-grip")!, "dragstart", startTransfer);
    const foreignTransfer = queueTransfer();
    foreignTransfer.types = ["application/x-vera-task"];
    await queueDrag(ctx, rows[0]!, "dragover", foreignTransfer, 10);
    await queueDrag(ctx, rows[0]!, "drop", foreignTransfer, 10);
    await queueDrag(ctx, rows[1]!.querySelector(".arc-queue-grip")!, "dragend", startTransfer);
    await ctx.settle();
    expect(ctx.store.listQueue().items.map(task => task.id)).toEqual([second.id, third.id, first.id]);
    expect(ctx.calls.filter(call => call.name === "move_queue_task_to")).toEqual([]);
    expect(rows[0]!.getAttribute("data-drop")).toBeNull();
});

test("@core desktop queue drag ending outside rows clears its state", async () => {
    const ctx = await setup();
    const first = ctx.store.createTask({ title: "Chart" });
    const second = ctx.store.createTask({ title: "Sail" });
    const third = ctx.store.createTask({ title: "Compass" });
    for (const task of [first, second, third]) ctx.store.enqueueTask(task.id);
    await ctx.renderNodes(<ArcSourcesProvider sources={{ arc: ctx.source }}>
        <RoutedShell initial={{ kind: "arcTasks" }} onOpenTask={() => {}} onOpenTasks={() => {}} />
    </ArcSourcesProvider>);
    await ctx.settle();
    const button = (label: string) => Array.from(ctx.container.querySelectorAll("button")).find(item => item.textContent?.trim() === label)!;
    await act(async () => button("Queue").click());
    await ctx.settle();
    ctx.calls.length = 0;
    const rows = setRowRects(ctx);

    const transfer = queueTransfer();
    await queueDrag(ctx, rows[1]!.querySelector(".arc-queue-grip")!, "dragstart", transfer);
    await ctx.settle();
    expect(rows[1]!.getAttribute("data-dragging")).not.toBeNull();
    await queueDrag(ctx, rows[0]!, "dragover", transfer, 10);
    expect(rows[0]!.getAttribute("data-drop")).toBe("before");
    await queueWindowEvent(ctx, "dragend");
    await ctx.settle();
    expect(ctx.container.querySelector("[data-dragging]")).toBeNull();
    expect(ctx.container.querySelector(".arc-queue-row[data-drop]")).toBeNull();

    const dropped = queueTransfer();
    await queueDrag(ctx, rows[1]!.querySelector(".arc-queue-grip")!, "dragstart", dropped);
    await ctx.settle();
    await queueDrag(ctx, rows[0]!, "dragover", dropped, 10);
    expect(rows[0]!.getAttribute("data-drop")).toBe("before");
    await queueWindowEvent(ctx, "drop");
    await ctx.settle();
    expect(ctx.container.querySelector("[data-dragging]")).toBeNull();
    expect(ctx.container.querySelector(".arc-queue-row[data-drop]")).toBeNull();
    expect(ctx.store.listQueue().items.map(task => task.id)).toEqual([first.id, second.id, third.id]);
    expect(ctx.calls.filter(call => call.name === "move_queue_task_to")).toEqual([]);
});

test("@core desktop queue failed drag write shows the error without refreshing", async () => {
    const ctx = await setup();
    const first = ctx.store.createTask({ title: "Chart" });
    const second = ctx.store.createTask({ title: "Sail" });
    const third = ctx.store.createTask({ title: "Compass" });
    for (const task of [first, second, third]) ctx.store.enqueueTask(task.id);
    await ctx.renderNodes(<ArcSourcesProvider sources={{ arc: ctx.source }}>
        <RoutedShell initial={{ kind: "arcTasks" }} onOpenTask={() => {}} onOpenTasks={() => {}} />
    </ArcSourcesProvider>);
    await ctx.settle();
    const button = (label: string) => Array.from(ctx.container.querySelectorAll("button")).find(item => item.textContent?.trim() === label)!;
    await act(async () => button("Queue").click());
    await ctx.settle();
    ctx.calls.length = 0;
    let writes = 0;
    ctx.source.moveQueuedTaskTo = async () => {
        writes += 1;
        throw new ArcSourceError("transport", "Could not reorder the queue.");
    };
    const rows = setRowRects(ctx);
    const transfer = queueTransfer();
    await queueDrag(ctx, rows[1]!.querySelector(".arc-queue-grip")!, "dragstart", transfer);
    await queueDrag(ctx, rows[0]!, "dragover", transfer, 10);
    await queueDrag(ctx, rows[0]!, "drop", transfer, 10);
    await ctx.settle();
    expect(writes).toBe(1);
    expect(ctx.container.querySelector('[role="alert"]')?.textContent).toContain("Could not reorder the queue.");
    expect(ctx.calls.filter(call => call.name === "list_queue")).toEqual([]);
    expect(ctx.store.listQueue().items.map(task => task.id)).toEqual([first.id, second.id, third.id]);
});

test("@core desktop queue unknown drag write refreshes without retrying", async () => {
    const ctx = await setup();
    const first = ctx.store.createTask({ title: "Chart" });
    const second = ctx.store.createTask({ title: "Sail" });
    const third = ctx.store.createTask({ title: "Compass" });
    for (const task of [first, second, third]) ctx.store.enqueueTask(task.id);
    await ctx.renderNodes(<ArcSourcesProvider sources={{ arc: ctx.source }}>
        <RoutedShell initial={{ kind: "arcTasks" }} onOpenTask={() => {}} onOpenTasks={() => {}} />
    </ArcSourcesProvider>);
    await ctx.settle();
    const button = (label: string) => Array.from(ctx.container.querySelectorAll("button")).find(item => item.textContent?.trim() === label)!;
    await act(async () => button("Queue").click());
    await ctx.settle();
    ctx.calls.length = 0;
    let writes = 0;
    ctx.source.moveQueuedTaskTo = async (ref, target, placement) => {
        writes += 1;
        ctx.store.moveQueuedTaskTo(ref, target, placement);
        throw new ArcSourceError("transport", "The outcome is unknown. Check the queue.", true);
    };
    const rows = setRowRects(ctx);
    const transfer = queueTransfer();
    await queueDrag(ctx, rows[1]!.querySelector(".arc-queue-grip")!, "dragstart", transfer);
    await queueDrag(ctx, rows[0]!, "dragover", transfer, 10);
    await queueDrag(ctx, rows[0]!, "drop", transfer, 10);
    await ctx.settle();
    expect(writes).toBe(1);
    expect(ctx.container.querySelector('[role="alert"]')?.textContent).toContain("outcome is unknown");
    expect(ctx.calls.filter(call => call.name === "list_queue").length).toBeGreaterThan(0);
    expect(ctx.store.listQueue().items.map(task => task.id)).toEqual([second.id, first.id, third.id]);
    expect(Array.from(ctx.container.querySelectorAll(".arc-queue-task > span:first-child")).map(node => node.textContent)).toEqual(["Sail", "Chart", "Compass"]);
    await ctx.settle();
    expect(writes).toBe(1);
});

test("@core desktop queue filtered drag passes the project", async () => {
    const ctx = await setup();
    const project = ctx.store.createProject({ name: "Crow voyage" });
    const first = ctx.store.createTask({ title: "Chart", project: project.key });
    const second = ctx.store.createTask({ title: "Sail", project: project.key });
    const third = ctx.store.createTask({ title: "Compass" });
    for (const task of [first, second, third]) ctx.store.enqueueTask(task.id);
    await ctx.renderNodes(<ArcSourcesProvider sources={{ arc: ctx.source }}>
        <RoutedShell initial={{ kind: "arcTasks" }} onOpenTask={() => {}} onOpenTasks={() => {}} />
    </ArcSourcesProvider>);
    await ctx.settle();
    const button = (label: string) => Array.from(ctx.container.querySelectorAll("button")).find(item => item.textContent?.trim() === label)!;
    await act(async () => button("Queue").click());
    await ctx.settle();
    await act(async () => ctx.container.querySelector<HTMLButtonElement>('button[aria-label="Project: All projects"]')!.click());
    await ctx.settle();
    await act(async () => button("Crow voyage").click());
    await ctx.settle();
    ctx.calls.length = 0;
    const rows = setRowRects(ctx);
    expect(rows).toHaveLength(2);
    const transfer = queueTransfer();
    await queueDrag(ctx, rows[1]!.querySelector(".arc-queue-grip")!, "dragstart", transfer);
    await queueDrag(ctx, rows[0]!, "dragover", transfer, 10);
    await queueDrag(ctx, rows[0]!, "drop", transfer, 10);
    await ctx.settle();
    expect(ctx.calls.filter(call => call.name === "move_queue_task_to").map(call => call.params)).toEqual([
        { ref: second.id, target: first.id, placement: "before", project: project.key },
    ]);
});

test("@core desktop queue no-op drag shows no line and sends nothing", async () => {
    const ctx = await setup();
    const first = ctx.store.createTask({ title: "Chart" });
    const second = ctx.store.createTask({ title: "Sail" });
    const third = ctx.store.createTask({ title: "Compass" });
    for (const task of [first, second, third]) ctx.store.enqueueTask(task.id);
    await ctx.renderNodes(<ArcSourcesProvider sources={{ arc: ctx.source }}>
        <RoutedShell initial={{ kind: "arcTasks" }} onOpenTask={() => {}} onOpenTasks={() => {}} />
    </ArcSourcesProvider>);
    await ctx.settle();
    const button = (label: string) => Array.from(ctx.container.querySelectorAll("button")).find(item => item.textContent?.trim() === label)!;
    await act(async () => button("Queue").click());
    await ctx.settle();
    ctx.calls.length = 0;
    const rows = setRowRects(ctx);
    const transfer = queueTransfer();
    await queueDrag(ctx, rows[0]!.querySelector(".arc-queue-grip")!, "dragstart", transfer);
    const changing = await queueDrag(ctx, rows[2]!, "dragover", transfer, 10);
    expect(changing.defaultPrevented).toBe(true);
    expect(rows[2]!.getAttribute("data-drop")).toBe("before");
    const noop = await queueDrag(ctx, rows[1]!, "dragover", transfer, 10);
    expect(noop.defaultPrevented).toBe(false);
    expect(ctx.container.querySelector(".arc-queue-row[data-drop]")).toBeNull();
    await queueDrag(ctx, rows[1]!, "drop", transfer, 10);
    await ctx.settle();
    expect(ctx.calls.filter(call => call.name === "move_queue_task_to")).toEqual([]);
    expect(ctx.store.listQueue().items.map(task => task.id)).toEqual([first.id, second.id, third.id]);

    const self = queueTransfer();
    await queueDrag(ctx, rows[0]!.querySelector(".arc-queue-grip")!, "dragstart", self);
    const onSelf = await queueDrag(ctx, rows[0]!, "dragover", self, 60);
    expect(onSelf.defaultPrevented).toBe(false);
    expect(ctx.container.querySelector(".arc-queue-row[data-drop]")).toBeNull();
    await queueDrag(ctx, rows[0]!, "drop", self, 60);
    await ctx.settle();
    expect(ctx.calls.filter(call => call.name === "move_queue_task_to")).toEqual([]);
    expect(ctx.store.listQueue().items.map(task => task.id)).toEqual([first.id, second.id, third.id]);
});

test("@core desktop queue keeps an active drag through a refresh", async () => {
    const ctx = await setup();
    const first = ctx.store.createTask({ title: "Chart" });
    const second = ctx.store.createTask({ title: "Sail" });
    const third = ctx.store.createTask({ title: "Compass" });
    for (const task of [first, second, third]) ctx.store.enqueueTask(task.id);
    await ctx.renderNodes(<ArcSourcesProvider sources={{ arc: ctx.source }}>
        <RoutedShell initial={{ kind: "arcTasks" }} onOpenTask={() => {}} onOpenTasks={() => {}} />
    </ArcSourcesProvider>);
    await ctx.settle();
    const button = (label: string) => Array.from(ctx.container.querySelectorAll("button")).find(item => item.textContent?.trim() === label)!;
    await act(async () => button("Queue").click());
    await ctx.settle();
    const rows = setRowRects(ctx);
    const grip = rows[1]!.querySelector<HTMLButtonElement>(".arc-queue-grip")!;
    const transfer = queueTransfer();
    await queueDrag(ctx, grip, "dragstart", transfer);
    await ctx.settle();
    expect(rows[1]!.getAttribute("data-dragging")).not.toBeNull();

    const original = ctx.source.loadQueue.bind(ctx.source);
    let release!: () => void;
    let loads = 0;
    ctx.source.loadQueue = async (request) => {
        loads += 1;
        await new Promise<void>((resolve) => { release = resolve; });
        return original(request);
    };
    await act(async () => { ctx.window.document.dispatchEvent(new ctx.window.Event("arc-record-closed")); });
    await ctx.settle();
    expect(loads).toBe(1);
    expect(grip.disabled).toBe(false);
    expect(grip.getAttribute("draggable")).toBe("true");

    await queueDrag(ctx, rows[0]!, "dragover", transfer, 10);
    expect(rows[0]!.getAttribute("data-drop")).toBe("before");
    await queueWindowEvent(ctx, "dragend");
    await ctx.settle();
    expect(ctx.container.querySelector("[data-dragging]")).toBeNull();
    expect(ctx.container.querySelector(".arc-queue-row[data-drop]")).toBeNull();
    await act(async () => release());
    await ctx.settle();
    expect(ctx.store.listQueue().items.map(task => task.id)).toEqual([first.id, second.id, third.id]);
});

test("@core desktop queue grips are disabled while a reorder write is in flight", async () => {
    const ctx = await setup();
    const first = ctx.store.createTask({ title: "Chart" });
    const second = ctx.store.createTask({ title: "Sail" });
    ctx.store.enqueueTask(first.id);
    ctx.store.enqueueTask(second.id);
    let finish!: () => void;
    let writes = 0;
    ctx.source.moveQueuedTaskTo = async () => {
        writes++;
        await new Promise<void>(resolve => { finish = resolve; });
    };
    await ctx.renderNodes(<ArcSourcesProvider sources={{ arc: ctx.source }}>
        <RoutedShell initial={{ kind: "arcTasks" }} onOpenTask={() => {}} onOpenTasks={() => {}} />
    </ArcSourcesProvider>);
    await ctx.settle();
    const button = (label: string) => Array.from(ctx.container.querySelectorAll("button")).find(item => item.textContent?.trim() === label)!;
    await act(async () => button("Queue").click());
    await ctx.settle();
    const rows = setRowRects(ctx);
    const transfer = queueTransfer();
    await queueDrag(ctx, rows[1]!.querySelector(".arc-queue-grip")!, "dragstart", transfer);
    await queueDrag(ctx, rows[0]!, "dragover", transfer, 10);
    await queueDrag(ctx, rows[0]!, "drop", transfer, 10);
    expect(writes).toBe(1);
    const grips = Array.from(ctx.container.querySelectorAll<HTMLButtonElement>(".arc-queue-grip"));
    expect(grips.every(grip => grip.disabled)).toBe(true);
    const refused = await queueDrag(ctx, grips[0]!, "dragstart", queueTransfer());
    expect(refused.defaultPrevented).toBe(true);
    await queueDrag(ctx, rows[1]!, "dragover", queueTransfer(), 10);
    expect(ctx.container.querySelector("[data-dragging], .arc-queue-row[data-drop]")).toBeNull();
    await act(async () => finish());
    await ctx.settle();
    expect(Array.from(ctx.container.querySelectorAll<HTMLButtonElement>(".arc-queue-grip")).every(grip => !grip.disabled)).toBe(true);
});

async function openQueueRows(ctx: Awaited<ReturnType<typeof setup>>, titles: string[], onOpenTask: (id: string) => void = () => {}) {
    const tasks = titles.map(title => ctx.store.createTask({ title }));
    for (const task of tasks) ctx.store.enqueueTask(task.id);
    await ctx.renderNodes(<ArcSourcesProvider sources={{ arc: ctx.source }}>
        <RoutedShell initial={{ kind: "arcTasks" }} onOpenTask={onOpenTask} onOpenTasks={() => {}} />
    </ArcSourcesProvider>);
    await ctx.settle();
    const queue = Array.from(ctx.container.querySelectorAll("button")).find(item => item.textContent?.trim() === "Queue")!;
    await act(async () => queue.click());
    await ctx.settle();
    return { tasks, rows: setRowRects(ctx) };
}

function watchWindowDragListeners(ctx: Awaited<ReturnType<typeof setup>>) {
    const log = { added: [] as string[], removed: [] as string[] };
    const add = ctx.window.addEventListener.bind(ctx.window);
    const remove = ctx.window.removeEventListener.bind(ctx.window);
    ctx.window.addEventListener = ((type: string, ...rest: unknown[]) => {
        if (type === "dragend" || type === "drop") log.added.push(type);
        return (add as (...args: unknown[]) => void)(type, ...rest);
    }) as never;
    ctx.window.removeEventListener = ((type: string, ...rest: unknown[]) => {
        if (type === "dragend" || type === "drop") log.removed.push(type);
        return (remove as (...args: unknown[]) => void)(type, ...rest);
    }) as never;
    return log;
}

test("@core desktop queue keeps the line while the pointer stays inside the list", async () => {
    const ctx = await setup();
    const { rows } = await openQueueRows(ctx, ["Chart", "Sail", "Compass"]);
    const list = ctx.container.querySelector<HTMLElement>(".arc-queue-list")!;
    list.getBoundingClientRect = () => ({
        x: 0, y: 0, top: 0, bottom: 120, left: 0, right: 1000, width: 1000, height: 120, toJSON: () => ({}),
    }) as DOMRect;
    const transfer = queueTransfer();
    await queueDrag(ctx, rows[1]!.querySelector(".arc-queue-grip")!, "dragstart", transfer);
    await queueDrag(ctx, rows[0]!, "dragover", transfer, 10);
    expect(rows[0]!.getAttribute("data-drop")).toBe("before");
    await queueDrag(ctx, rows[0]!, "dragleave", transfer, 60, 500);
    expect(rows[0]!.getAttribute("data-drop")).toBe("before");
    await queueDrag(ctx, rows[0]!, "dragleave", transfer, 500, 500);
    expect(ctx.container.querySelector(".arc-queue-row[data-drop]")).toBeNull();
    await queueWindowEvent(ctx, "dragend");
});

test("@core desktop queue removes its window listeners when a drag ends or the page unmounts", async () => {
    const ctx = await setup();
    const { rows } = await openQueueRows(ctx, ["Chart", "Sail", "Compass"]);
    const log = watchWindowDragListeners(ctx);
    const grip = rows[1]!.querySelector(".arc-queue-grip")!;
    await queueDrag(ctx, grip, "dragstart", queueTransfer());
    expect(log.added.sort()).toEqual(["dragend", "drop"]);
    await queueWindowEvent(ctx, "dragend");
    expect(log.removed.sort()).toEqual(["dragend", "drop"]);
    await queueWindowEvent(ctx, "dragend");
    expect(log.removed).toHaveLength(2);
    expect(ctx.container.querySelector("[data-dragging]")).toBeNull();

    await queueDrag(ctx, grip, "dragstart", queueTransfer());
    expect(log.added).toHaveLength(4);
    await ctx.clear();
    expect(log.removed).toHaveLength(4);
});

test("@core desktop queue refuses a new drag while the list is loading", async () => {
    const ctx = await setup();
    const { rows } = await openQueueRows(ctx, ["Chart", "Sail", "Compass"]);
    const original = ctx.source.loadQueue.bind(ctx.source);
    let release!: () => void;
    ctx.source.loadQueue = async (request) => {
        await new Promise<void>((resolve) => { release = resolve; });
        return original(request);
    };
    await act(async () => { ctx.window.document.dispatchEvent(new ctx.window.Event("arc-record-closed")); });
    await ctx.settle();
    const grip = rows[1]!.querySelector<HTMLButtonElement>(".arc-queue-grip")!;
    expect(grip.disabled).toBe(true);
    const refused = await queueDrag(ctx, grip, "dragstart", queueTransfer());
    expect(refused.defaultPrevented).toBe(true);
    await ctx.settle();
    await queueDrag(ctx, rows[0]!, "dragover", queueTransfer(), 10);
    expect(ctx.container.querySelector("[data-dragging], .arc-queue-row[data-drop]")).toBeNull();
    await act(async () => release());
    await ctx.settle();
});

test("@core desktop queue dims the dragged row on the frame after dragstart", async () => {
    const ctx = await setup();
    const { rows } = await openQueueRows(ctx, ["Chart", "Sail", "Compass"]);
    const frames = new Map<number, () => void>();
    let next = 0;
    Object.defineProperty(globalThis, "requestAnimationFrame", { configurable: true, writable: true, value: (callback: () => void) => {
        frames.set(++next, callback);
        return next;
    } });
    Object.defineProperty(globalThis, "cancelAnimationFrame", { configurable: true, writable: true, value: (handle: number) => { frames.delete(handle); } });
    const grip = rows[1]!.querySelector(".arc-queue-grip")!;
    await queueDrag(ctx, grip, "dragstart", queueTransfer());
    expect(rows[1]!.getAttribute("data-dragging")).toBeNull();
    expect(frames.size).toBe(1);
    await act(async () => { for (const frame of [...frames.values()]) frame(); frames.clear(); });
    expect(rows[1]!.getAttribute("data-dragging")).not.toBeNull();
    await queueWindowEvent(ctx, "dragend");
    expect(ctx.container.querySelector("[data-dragging]")).toBeNull();

    await queueDrag(ctx, grip, "dragstart", queueTransfer());
    expect(frames.size).toBe(1);
    await queueWindowEvent(ctx, "dragend");
    expect(frames.size).toBe(0);
    expect(ctx.container.querySelector("[data-dragging]")).toBeNull();
});

test("@core desktop queue ends the drag when the dragged row leaves the list", async () => {
    const ctx = await setup();
    const { tasks, rows } = await openQueueRows(ctx, ["Chart", "Sail", "Compass"]);
    const { notifyQueueChanged } = await import("../../clients/ui/src/pages/arc/queue-events.ts");
    const log = watchWindowDragListeners(ctx);
    await queueDrag(ctx, rows[1]!.querySelector(".arc-queue-grip")!, "dragstart", queueTransfer());
    await ctx.settle();
    expect(rows[1]!.getAttribute("data-dragging")).not.toBeNull();
    ctx.store.dequeueTask(tasks[1]!.id);
    await act(async () => notifyQueueChanged());
    await ctx.settle();
    expect(ctx.container.querySelectorAll(".arc-queue-row")).toHaveLength(2);
    expect(ctx.container.querySelector("[data-dragging]")).toBeNull();
    expect(log.removed.sort()).toEqual(["dragend", "drop"]);
});

test("@core desktop queue tab offers New task and opens the created task without queueing it", async () => {
    const ctx = await setup();
    await openQueueRows(ctx, ["Chart", "Sail"], (id) => ctx.opened.push(id));
    const button = (label: string) => frameButton(ctx.container, label);
    expect(pageHeading(ctx.container)).toBe("Queue");
    await act(async () => button("New task").click());
    const input = shownPage(ctx.container).querySelector<HTMLInputElement>('input[aria-label="Task title"]')!;
    expect(input).not.toBeNull();
    await act(async () => {
        Object.getOwnPropertyDescriptor(ctx.window.HTMLInputElement.prototype, "value")!.set!.call(input, "Raise the anchor");
        input.dispatchEvent(new ctx.window.Event("input", { bubbles: true }));
        input.closest("form")!.dispatchEvent(new ctx.window.Event("submit", { bubbles: true, cancelable: true }));
    });
    await ctx.settle();
    const created = ctx.store.listTasks({}).items.find(task => task.title === "Raise the anchor");
    expect(created).toBeDefined();
    expect(ctx.opened).toEqual([created!.id]);
    expect(ctx.store.listQueue().items.map(task => task.title)).toEqual(["Chart", "Sail"]);
    expect(ctx.container.querySelector('input[aria-label="Task title"]')).toBeNull();
});

test("@core desktop Tasks offers New task in the same header spot on every tab", async () => {
    const ctx = await setup();
    ctx.store.createTask({ title: "Chart the shoals", status: "ready" });
    ctx.store.createSavedFilter({ name: "Ready to sail", filter: { status: "ready" },
        view: { layout: "list", groupBy: "status", order: "priority", properties: [] } });
    function Tasks() {
        const [route, setRoute] = useState<Route>({ kind: "arcTasks" });
        return <ArcSourcesProvider sources={{ arc: ctx.source, savedFilters: ctx.source }}>
            <ArcShellPage route={route} visit={setRoute} onOpenTasks={(savedFilterId) => setRoute({ kind: "arcTasks", savedFilterId })} onOpenTask={() => {}} />
        </ArcSourcesProvider>;
    }
    await ctx.renderNodes(<Tasks />);
    await ctx.settle();
    const button = (name: string) => Array.from(shownPage(ctx.container).querySelectorAll("button")).find((item) => item.textContent?.trim() === name)!;
    const newTasks = () => Array.from(ctx.container.querySelectorAll<HTMLButtonElement>(".arc-frame-end button.solid-btn"))
        .filter((item) => item.textContent?.trim() === "New task");
    const expectOne = (tab: string) => {
        const found = newTasks();
        expect(found.length, tab).toBe(1);
        expect(found[0]!.disabled, tab).toBe(false);
        expect(found[0]!.querySelector("svg"), tab).not.toBeNull();
    };
    expectOne("All tasks");
    await act(async () => frameButton(ctx.container, "Queue").click());
    await ctx.settle();
    expect(ctx.container.querySelector("ol.arc-queue-list, .arc-queue-content")).not.toBeNull();
    expectOne("Queue");
    await act(async () => frameButton(ctx.container, "Tasks").click());
    await ctx.settle();
    await act(async () => button("Recent").click());
    await ctx.settle();
    expectOne("Recent");
    await act(async () => button("Saved searches").click());
    await act(async () => button("Ready to sail").click());
    await ctx.settle();
    expectOne("Saved searches");
});

test("@core desktop queue grip is the only draggable element in a row", async () => {
    const ctx = await setup();
    await openQueueRows(ctx, ["Chart", "Sail"]);
    const draggable = Array.from(ctx.container.querySelectorAll(".arc-queue-content *"))
        .filter((element) => element.getAttribute("draggable") === "true");
    expect(draggable.length).toBe(2);
    for (const element of draggable) expect(element.classList.contains("arc-queue-grip")).toBe(true);
    const grip = ctx.container.querySelector(".arc-queue-grip")!;
    expect(grip.classList.contains("ghost-btn")).toBe(false);
});

test("@core desktop queue New task is disabled while its form is open and returns focus on cancel", async () => {
    const ctx = await setup();
    await openQueueRows(ctx, ["Chart", "Sail"]);
    const button = (label: string) => frameButton(ctx.container, label);
    const newTask = button("New task");
    await act(async () => newTask.click());
    expect(newTask.disabled).toBe(true);
    await act(async () => { button("Cancel").focus(); button("Cancel").click(); });
    expect(newTask.disabled).toBe(false);
    expect(ctx.window.document.activeElement).toBe(newTask);
});

test("@core desktop queue uncertain create refresh points to All tasks, not the queue", async () => {
    const ctx = await setup();
    await openQueueRows(ctx, ["Chart", "Sail"]);
    ctx.source.taskCreate.createTask = async (input) => {
        ctx.store.createTask(input);
        return { ok: false, code: "transport", message: "Disconnected" };
    };
    const button = (label: string) => frameButton(ctx.container, label);
    await act(async () => button("New task").click());
    const input = shownPage(ctx.container).querySelector<HTMLInputElement>('input[aria-label="Task title"]')!;
    await act(async () => {
        Object.getOwnPropertyDescriptor(ctx.window.HTMLInputElement.prototype, "value")!.set!.call(input, "Maybe created");
        input.dispatchEvent(new ctx.window.Event("input", { bubbles: true }));
        input.closest("form")!.dispatchEvent(new ctx.window.Event("submit", { bubbles: true, cancelable: true }));
    });
    await ctx.settle();
    expect(shownPage(ctx.container).textContent).toContain("may have been created");
    await act(async () => button("Refresh").click());
    await ctx.settle();
    expect(shownPage(ctx.container).textContent).toContain("A new task is not queued");
    expect(shownPage(ctx.container).textContent).toContain("All tasks");
    expect(input.value).toBe("Maybe created");
    expect(ctx.store.listQueue().items.map(task => task.title)).toEqual(["Chart", "Sail"]);
});

test("@core desktop All tasks returns focus to New task when the sheet is cancelled", async () => {
    const ctx = await setup();
    ctx.store.createTask({ title: "Chart" });
    await ctx.renderNodes(<ArcSourcesProvider sources={{ arc: ctx.source }}>
        <RoutedShell initial={{ kind: "arcTasks" }} onOpenTask={() => {}} onOpenTasks={() => {}} />
    </ArcSourcesProvider>);
    await ctx.settle();
    const button = (label: string) => Array.from(ctx.container.querySelectorAll("button")).find(item => item.textContent?.trim() === label)!;
    const newTask = button("New task");
    await act(async () => newTask.click());
    expect(ctx.container.querySelector(".arc-create-form")).not.toBeNull();
    await act(async () => { button("Cancel").focus(); button("Cancel").click(); });
    expect(ctx.window.document.activeElement).toBe(newTask);
});

async function showCatalog(ctx: Awaited<ReturnType<typeof setup>>, route: Route, navigate: (next: Route) => void = () => {}) {
    await ctx.renderNodes(<CatalogNavigation.Provider value={navigate}>
        <ArcSourcesProvider sources={{ arc: ctx.source }}><ArcShellPage route={route} onOpenTask={() => {}} /></ArcSourcesProvider>
    </CatalogNavigation.Provider>);
    await ctx.settle();
}

async function typeInto(ctx: Awaited<ReturnType<typeof setup>>, input: HTMLInputElement, value: string) {
    await act(async () => {
        Object.getOwnPropertyDescriptor(ctx.window.HTMLInputElement.prototype, "value")?.set?.call(input, value);
        input.dispatchEvent(new ctx.window.Event("input", { bubbles: true }) as unknown as Event);
    });
    await act(async () => { await new Promise((done) => setTimeout(done, 220)); });
    await ctx.settle();
}

function epicNames(container: HTMLElement): string[] {
    return Array.from(shownPage(container).querySelectorAll("[data-arc-epic]")).map((row) => row.textContent ?? "");
}

test("the Epics tab searches epics by name and by project name, and clearing restores them", async () => {
    const ctx = await setup();
    const port = ctx.store.createProject({ name: "Port" });
    const harbor = ctx.store.createProject({ name: "Harbor" });
    ctx.store.createEpic({ project: port.key, name: "Survey" });
    ctx.store.createEpic({ project: harbor.key, name: "Dock repairs" });
    await showCatalog(ctx, { kind: "arcProjects", epics: true });
    const search = shownPage(ctx.container).querySelector<HTMLInputElement>('input[aria-label="Search epics"]')!;
    expect(search).not.toBeNull();
    await typeInto(ctx, search, "port");
    expect(epicNames(ctx.container).map((name) => name.includes("Survey"))).toEqual([true]);
    await typeInto(ctx, search, "nothing like this");
    expect(shownPage(ctx.container).querySelector(".arc-catalog-empty h3")?.textContent).toBe("No matching epics");
    const clear = Array.from(shownPage(ctx.container).querySelectorAll("button")).find((button) => button.textContent === "Clear search")!;
    await act(async () => { clear.click(); });
    await act(async () => { await new Promise((done) => setTimeout(done, 220)); });
    await ctx.settle();
    expect(epicNames(ctx.container)).toHaveLength(2);
});

test("the Epics tab puts Show archived in the Display menu, next to the search", async () => {
    const ctx = await setup();
    const port = ctx.store.createProject({ name: "Port" });
    const old = ctx.store.createEpic({ project: port.key, name: "Old survey" });
    ctx.store.createEpic({ project: port.key, name: "New survey" });
    await ctx.source.archiveEpic(old.key);
    await showCatalog(ctx, { kind: "arcProjects", epics: true });
    const search = shownPage(ctx.container).querySelector<HTMLInputElement>('input[aria-label="Search epics"]')!;
    await typeInto(ctx, search, "survey");
    expect(epicNames(ctx.container).map((name) => name.includes("New survey"))).toEqual([true]);
    expect(shownPage(ctx.container).querySelector('.arc-work-toolbar > label:not(.search-field)')).toBeNull();
    const archived = shownPage(ctx.container).querySelector<HTMLInputElement>('.arc-filter-menu input[type="checkbox"]')!;
    await act(async () => { archived.click(); });
    await act(async () => { await new Promise((done) => setTimeout(done, 220)); });
    await ctx.settle();
    expect(epicNames(ctx.container)).toHaveLength(2);
});

test("the Epics tab remembers its Order by choice and shows Created", async () => {
    const ctx = await setup();
    const port = ctx.store.createProject({ name: "Port" });
    ctx.store.createEpic({ project: port.key, name: "Survey" });
    await showCatalog(ctx, { kind: "arcProjects", epics: true });
    expect(shownPage(ctx.container).querySelector('th[data-field="Created"]')).not.toBeNull();
    const order = shownPage(ctx.container).querySelector<HTMLSelectElement>('.arc-filter-menu select')!;
    await act(async () => {
        Object.getOwnPropertyDescriptor(ctx.window.HTMLSelectElement.prototype, "value")?.set?.call(order, "newest");
        order.dispatchEvent(new ctx.window.Event("change", { bubbles: true }) as unknown as Event);
    });
    await ctx.settle();
    expect(JSON.parse(ctx.window.localStorage.getItem("vera.arc.catalog.epics.display") ?? "{}").order).toBe("newest");
});

test("a project's page lists its archived epics when Show archived is on", async () => {
    const ctx = await setup();
    const port = ctx.store.createProject({ name: "Port" });
    ctx.store.createEpic({ project: port.key, name: "Survey" });
    ctx.store.archiveEpic(ctx.store.createEpic({ project: port.key, name: "Dredging" }).key);
    await showCatalog(ctx, { kind: "arcProjects", project: port.key });
    expect(shownPage(ctx.container).textContent).not.toContain("Dredging");
    const archived = [...shownPage(ctx.container).querySelectorAll("label")].find((label) => label.textContent?.includes("Show archived"))!;
    await act(async () => { archived.querySelector("input")!.click(); });
    await ctx.settle();
    expect(shownPage(ctx.container).textContent).toContain("Dredging");
});

test("the Epics tab's first fetch already uses the remembered order", async () => {
    const ctx = await setup();
    const port = ctx.store.createProject({ name: "Port" });
    ctx.store.createEpic({ project: port.key, name: "Survey" });
    ctx.window.localStorage.setItem("vera.arc.catalog.epics.display", JSON.stringify({ order: "newest" }));
    const seen: unknown[] = [];
    const listEpics = ctx.source.listEpics;
    ctx.source.listEpics = (page, signal) => { seen.push(page.order); return listEpics(page, signal); };
    await showCatalog(ctx, { kind: "arcProjects", epics: true });
    await ctx.settle();
    expect(seen[0]).toBe("newest");
});

test("the Projects tab's first fetch already uses the remembered order", async () => {
    const ctx = await setup();
    ctx.store.createProject({ name: "Port" });
    ctx.window.localStorage.setItem("vera.arc.catalog.display", JSON.stringify({ order: "oldest" }));
    const seen: unknown[] = [];
    const listProjects = ctx.source.listProjects;
    ctx.source.listProjects = (query, signal) => { seen.push(query.order); return listProjects(query, signal); };
    await showCatalog(ctx, { kind: "arcProjects" });
    await ctx.settle();
    expect(seen[0]).toBe("oldest");
});

test("a Projects list saved before the Created column shows it once, and a later hide sticks", async () => {
    const ctx = await setup();
    ctx.store.createProject({ name: "Port" });
    ctx.window.localStorage.setItem("vera.arc.catalog.display", JSON.stringify({ order: "name", layout: "list", columns: ["Status", "Epics", "Target", "Stored on"] }));
    await showCatalog(ctx, { kind: "arcProjects" });
    await ctx.settle();
    expect(shownPage(ctx.container).querySelector('th[data-field="Created"]')).not.toBeNull();
    const createdPill = () => [...ctx.container.querySelectorAll<HTMLButtonElement>('[role="group"][aria-label="Properties"] button')].find((button) => button.textContent?.includes("Created"))!;
    await act(async () => { createdPill().click(); });
    await ctx.settle();
    expect(JSON.parse(ctx.window.localStorage.getItem("vera.arc.catalog.display") ?? "{}").version).toBe(2);
    expect(shownPage(ctx.container).querySelector('th[data-field="Created"]')).toBeNull();
    expect(createdPill().getAttribute("aria-pressed")).toBe("false");
    await showCatalog(ctx, { kind: "arcProjects" });
    await ctx.settle();
    expect(shownPage(ctx.container).querySelector('th[data-field="Created"]')).toBeNull();
});

test("the Epics tab says No epics yet when there are none and leaves the Projects list out", async () => {
    const ctx = await setup();
    await showCatalog(ctx, { kind: "arcProjects", epics: true });
    expect(shownPage(ctx.container).querySelector(".arc-catalog-empty h3")?.textContent).toBe("No epics yet");
});

test("an epic opened from the Epics tab carries the Epics route so Back returns there", async () => {
    const ctx = await setup();
    const port = ctx.store.createProject({ name: "Port" });
    const survey = ctx.store.createEpic({ project: port.key, name: "Survey" });
    const visits: unknown[] = [];
    await ctx.renderNodes(<CatalogNavigation.Provider value={(route) => visits.push(route)}>
        <ArcSourcesProvider sources={{ arc: ctx.source }}><ArcShellPage route={{ kind: "arcProjects", epics: true }} onOpenTask={() => {}} /></ArcSourcesProvider>
    </CatalogNavigation.Provider>);
    await ctx.settle();
    const row = shownPage(ctx.container).querySelector<HTMLElement>(`[data-arc-epic="${survey.key}"]`)!;
    await act(async () => { row.querySelector("button")?.click(); });
    expect(visits).toEqual([{ kind: "arcProjects", project: port.key, epic: survey.key, epics: true }]);
});

test("a new epic needs a project to be picked before it is created", async () => {
    const ctx = await setup();
    ctx.store.createProject({ name: "Port" });
    await showCatalog(ctx, { kind: "arcProjects", epics: true });
    const open = Array.from(ctx.container.querySelectorAll("button")).find((button) => button.textContent?.includes("New epic"))!;
    await act(async () => { open.click(); });
    await ctx.settle();
    const name = ctx.container.querySelector<HTMLInputElement>('input[placeholder="Epic name"]')!;
    await act(async () => {
        Object.getOwnPropertyDescriptor(ctx.window.HTMLInputElement.prototype, "value")?.set?.call(name, "Survey");
        name.dispatchEvent(new ctx.window.Event("input", { bubbles: true }) as unknown as Event);
    });
    const create = Array.from(ctx.container.querySelectorAll("button")).find((button) => button.textContent === "Create epic")!;
    await act(async () => { create.click(); });
    await ctx.settle();
    expect(ctx.container.querySelector('[role="alert"]')?.textContent).toBe("Choose a project for this epic.");
});

// Lets the catalog move itself between its lists and records, as the window does.
function CatalogShell({ initial }: { readonly initial: Route }) {
    const [route, setRoute] = useState<Route>(initial);
    return <CatalogNavigation.Provider value={setRoute}>
        <ArcShellPage route={route} visit={setRoute} onOpenTask={() => {}} />
    </CatalogNavigation.Provider>;
}

async function browseCatalog(ctx: Awaited<ReturnType<typeof setup>>, initial: Route) {
    await ctx.renderNodes(<ArcSourcesProvider sources={{ arc: ctx.source }}><CatalogShell initial={initial} /></ArcSourcesProvider>);
    await ctx.settle();
}

function shownElement<T extends HTMLElement>(ctx: Awaited<ReturnType<typeof setup>>, selector: string): T {
    return shownPage(ctx.container).querySelector<T>(selector)!;
}

function shownButton(ctx: Awaited<ReturnType<typeof setup>>, label: string): HTMLButtonElement {
    return Array.from(ctx.container.querySelectorAll<HTMLButtonElement>("button"))
        .find((button) => !button.closest("[hidden]") && button.textContent?.trim() === label)!;
}

// A click in happy-dom does not move focus, so focus first as a real click does.
async function press(ctx: Awaited<ReturnType<typeof setup>>, button: HTMLElement) {
    await act(async () => { button.focus(); button.click(); });
    await ctx.settle();
}

test("Back to Epics keeps the search, Show archived and focus on the opened row", async () => {
    const ctx = await setup();
    const port = ctx.store.createProject({ name: "Port" });
    const survey = ctx.store.createEpic({ project: port.key, name: "Survey" });
    ctx.store.createEpic({ project: port.key, name: "Dredging" });
    await browseCatalog(ctx, { kind: "arcProjects", epics: true });
    await press(ctx, shownElement(ctx, '.arc-filter-menu input[type="checkbox"]'));
    await typeInto(ctx, shownElement(ctx, 'input[aria-label="Search epics"]'), "surv");
    await press(ctx, shownElement(ctx, `[data-arc-epic="${survey.key}"] button`));
    await press(ctx, shownButton(ctx, "Back to Epics"));
    expect(shownElement<HTMLInputElement>(ctx, 'input[aria-label="Search epics"]').value).toBe("surv");
    expect(shownElement<HTMLInputElement>(ctx, '.arc-filter-menu input[type="checkbox"]').checked).toBe(true);
    expect(epicNames(ctx.container)).toHaveLength(1);
    expect(ctx.window.document.activeElement?.closest("[data-arc-epic]")?.getAttribute("data-arc-epic")).toBe(String(survey.key));
});

test("returning from a project page keeps the Projects search and focus on the opened project", async () => {
    const ctx = await setup();
    const port = ctx.store.createProject({ name: "Port" });
    ctx.store.createProject({ name: "Harbor" });
    await browseCatalog(ctx, { kind: "arcProjects" });
    await typeInto(ctx, shownElement(ctx, 'input[aria-label="Search projects"]'), "port");
    await press(ctx, shownElement(ctx, `[data-arc-project="${port.key}"] button`));
    await press(ctx, shownButton(ctx, "Arc projects"));
    expect(shownElement<HTMLInputElement>(ctx, 'input[aria-label="Search projects"]').value).toBe("port");
    expect(ctx.window.document.activeElement?.closest("[data-arc-project]")?.getAttribute("data-arc-project")).toBe(String(port.key));
});

test("closing New epic and clearing a search put focus back", async () => {
    const ctx = await setup();
    ctx.store.createProject({ name: "Port" });
    await browseCatalog(ctx, { kind: "arcProjects", epics: true });
    const newEpic = shownButton(ctx, "New epic");
    await press(ctx, newEpic);
    await press(ctx, shownButton(ctx, "Cancel"));
    expect(ctx.window.document.activeElement).toBe(newEpic);
    const search = shownElement<HTMLInputElement>(ctx, 'input[aria-label="Search epics"]');
    await typeInto(ctx, search, "nothing like this");
    await press(ctx, shownButton(ctx, "Clear search"));
    expect(ctx.window.document.activeElement).toBe(search);
});

test("saving and archiving an epic keep focus on its buttons", async () => {
    const ctx = await setup();
    const port = ctx.store.createProject({ name: "Port" });
    const survey = ctx.store.createEpic({ project: port.key, name: "Survey" });
    await browseCatalog(ctx, { kind: "arcProjects", project: port.key, epic: survey.key });
    const edit = shownButton(ctx, "Edit epic");
    await press(ctx, edit);
    await press(ctx, shownButton(ctx, "Save"));
    expect(ctx.window.document.activeElement).toBe(edit);
    await press(ctx, shownButton(ctx, "Archive"));
    expect(ctx.window.document.activeElement).toBe(shownButton(ctx, "Unarchive"));
    await press(ctx, shownButton(ctx, "Unarchive"));
    expect(ctx.window.document.activeElement).toBe(shownButton(ctx, "Archive"));
});
