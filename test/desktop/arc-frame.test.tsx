import { afterEach, describe, expect, test } from "bun:test";
import { Window } from "happy-dom";
import { act } from "react";
import type { Root } from "react-dom/client";

import { ArcFrame, currentTabId, frameTier, fullPageWidth, rowLayout, ROW_WIDTHS, tabsInMore, type ArcFrameProps } from "../../clients/ui/src/pages/arc/ArcFrame.tsx";
import { editorGlobals } from "./editor-dom.ts";

interface FrameContext {
    readonly window: Window;
    readonly visits: unknown[];
    render(props: Partial<ArcFrameProps> & { readonly route: ArcFrameProps["route"]; readonly width?: number }): Promise<void>;
}

let cleanup: (() => Promise<void>) | undefined;

afterEach(async () => {
    await cleanup?.();
    cleanup = undefined;
});

async function setup(): Promise<FrameContext> {
    const window = new Window({ url: "https://example.test/" });
    const width = { value: 900 };
    class FakeResizeObserver {
        constructor(private readonly callback: (entries: { contentRect: { width: number } }[]) => void) {}
        observe() {
            this.callback([{ contentRect: { width: width.value } }]);
        }
        disconnect() {}
    }
    const globals: Record<string, unknown> = {
        ...editorGlobals(window), window, document: window.document, navigator: window.navigator,
        HTMLElement: window.HTMLElement, Node: window.Node, Event: window.Event, CustomEvent: window.CustomEvent,
        KeyboardEvent: window.KeyboardEvent, MouseEvent: window.MouseEvent, IS_REACT_ACT_ENVIRONMENT: true,
        requestAnimationFrame: window.requestAnimationFrame.bind(window),
        cancelAnimationFrame: window.cancelAnimationFrame.bind(window),
        getComputedStyle: window.getComputedStyle.bind(window),
        IntersectionObserver: undefined, ResizeObserver: FakeResizeObserver,
    };
    const previous = new Map<string, PropertyDescriptor | undefined>();
    for (const [key, value] of Object.entries(globals)) {
        previous.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
        Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
    }
    const container = window.document.createElement("div");
    window.document.body.appendChild(container);
    const { createRoot } = await import("react-dom/client");
    const root: Root = createRoot(container as unknown as HTMLElement);
    const visits: unknown[] = [];
    const ctx: FrameContext = {
        window, visits,
        render: async ({ width: nextWidth, route, fullPage = false, ...props }) => {
            width.value = nextWidth ?? 900;
            await act(async () => {
                root.render(<ArcFrame route={route} fullPage={fullPage} visit={(target) => visits.push(target)} {...props}>
                    {(openNewTask) => <button type="button" data-testid="body" onClick={() => openNewTask("Draft")}>body</button>}
                </ArcFrame>);
            });
            for (let i = 0; i < 4; i++) await act(async () => { await new Promise((resolve) => setTimeout(resolve, 5)); });
        },
    };
    cleanup = async () => {
        await act(async () => { root.unmount(); });
        await window.happyDOM.close();
        for (const [key, descriptor] of previous) {
            if (descriptor) Object.defineProperty(globalThis, key, descriptor);
            else Reflect.deleteProperty(globalThis, key);
        }
    };
    return ctx;
}

function tab(ctx: FrameContext, name: string): HTMLButtonElement {
    const found = Array.from(ctx.window.document.querySelectorAll<HTMLButtonElement>(".arc-frame-tabs > button")).find((button) => button.textContent === name);
    if (!found) throw new Error(`No tab ${name}`);
    return found;
}

function more(ctx: FrameContext): HTMLButtonElement | null {
    return ctx.window.document.querySelector<HTMLButtonElement>(".arc-frame-more");
}

function current(ctx: FrameContext): string[] {
    return Array.from(ctx.window.document.querySelectorAll<HTMLButtonElement>(".arc-frame-tabs > button[aria-current='page']")).map((button) => button.textContent ?? "");
}

function tabLabels(ctx: FrameContext): (string | null)[] {
    return Array.from(ctx.window.document.querySelectorAll(".arc-frame-tabs > button:not(.arc-frame-more)")).map((button) => button.textContent);
}

describe("arc frame tabs", () => {
    test("only Arc with the whole page area has the Arc heading", async () => {
        const ctx = await setup();
        await ctx.render({ route: { kind: "arcTodos" }, fullPage: true });
        expect(ctx.window.document.querySelector("h1")?.textContent).toBe("Arc");
        expect(ctx.window.document.querySelector(".arc-frame")?.getAttribute("data-full-page")).toBe("true");
        expect(ctx.window.document.querySelector(".arc-frame-content > .arc-frame-row")).not.toBeNull();
        expect(ctx.window.document.querySelector(".arc-frame-content > .arc-frame-body")).not.toBeNull();
        await ctx.render({ route: { kind: "arcTodos" }, fullPage: false });
        expect(ctx.window.document.querySelector("h1")).toBeNull();
        expect(ctx.window.document.querySelector(".arc-frame")?.getAttribute("data-full-page")).toBeNull();
    });

    test("a full page steps its layout at the page column's width", () => {
        expect(fullPageWidth(1024)).toBe(982);
        expect(fullPageWidth(464)).toBe(422);
        expect(frameTier(fullPageWidth(1024))).toBe("wide");
        expect(frameTier(fullPageWidth(464))).toBe("narrow");
        expect(tabsInMore(fullPageWidth(464))).toEqual(["Todos"]);
    });

    test("each list route marks its own tab as current", () => {
        expect(currentTabId({ kind: "arcHome" })).toBe("Home");
        expect(currentTabId({ kind: "arcTasks" })).toBe("Tasks");
        expect(currentTabId({ kind: "arcTasks", queue: true })).toBe("Queue");
        expect(currentTabId({ kind: "arcProjects" })).toBe("Projects");
        expect(currentTabId({ kind: "arcProjects", epics: true })).toBe("Epics");
        expect(currentTabId({ kind: "arcProjects", project: 1, epic: 2, epics: true })).toBe("Epics");
        expect(currentTabId({ kind: "arcTodos" })).toBe("Todos");
    });

    test("tabs move into More at the row's widths", () => {
        expect(tabsInMore()).toEqual([]);
        expect(tabsInMore(467)).toEqual([]);
        expect(tabsInMore(466)).toEqual(["Todos"]);
        expect(tabsInMore(419)).toEqual(["Todos"]);
        expect(tabsInMore(418)).toEqual(["Todos", "Queue"]);
        expect(tabsInMore(359)).toEqual(["Todos", "Queue"]);
        expect(tabsInMore(358)).toEqual(["Todos", "Queue", "Projects"]);
        expect([611, 610].map(frameTier)).toEqual(["wide", "medium"]);
    });

    test("a scoped task list keeps Tasks current and a click visits the tab's route", async () => {
        const ctx = await setup();
        await ctx.render({ route: { kind: "arcTasks", criteria: { priority: 1 } } as never });
        expect(current(ctx)).toEqual(["Tasks"]);
        act(() => tab(ctx, "Queue").click());
        act(() => tab(ctx, "Todos").click());
        expect(ctx.visits).toEqual([{ kind: "arcTasks", queue: true }, { kind: "arcTodos" }]);
    });

    test("at 340px Todos, Queue and Projects are in More and More names the current tab", async () => {
        const ctx = await setup();
        await ctx.render({ route: { kind: "arcTodos" }, width: 340 });
        expect(ctx.window.document.querySelector(".arc-frame")?.getAttribute("data-tier")).toBe("tiny");
        expect(tabLabels(ctx)).toEqual(["Home", "Tasks", "Epics"]);
        expect(more(ctx)?.textContent).toBe("Todos");
        expect(more(ctx)?.getAttribute("aria-label")).toBe("More, Todos");
        expect(more(ctx)?.classList.contains("current")).toBe(true);
    });

    test("at 500px every tab is in the row and More is absent without the pane switch", async () => {
        const ctx = await setup();
        await ctx.render({ route: { kind: "arcHome" }, width: 500 });
        expect(tabLabels(ctx)).toEqual(["Home", "Tasks", "Epics", "Projects", "Queue", "Todos"]);
        expect(more(ctx)).toBeNull();
    });

    test("at 500px More holds only the pane switch", async () => {
        const ctx = await setup();
        await ctx.render({ route: { kind: "arcHome" }, width: 500, paneSwitch: { on: true, toggle: () => {} } });
        expect(tabLabels(ctx)).toEqual(["Home", "Tasks", "Epics", "Projects", "Queue", "Todos"]);
        act(() => more(ctx)?.click());
        const items = Array.from(ctx.window.document.querySelectorAll<HTMLElement>('[role^="menuitem"]')).map((item) => item.textContent);
        expect(items).toEqual(["Open tasks in right pane"]);
    });

    test("at 400px More holds Todos and Queue and visits Todos when chosen", async () => {
        const ctx = await setup();
        await ctx.render({ route: { kind: "arcHome" }, width: 400 });
        expect(tabLabels(ctx)).toEqual(["Home", "Tasks", "Epics", "Projects"]);
        act(() => more(ctx)?.click());
        const items = Array.from(ctx.window.document.querySelectorAll<HTMLElement>('[role^="menuitem"]')).map((item) => item.textContent);
        expect(items).toEqual(["Queue", "Todos"]);
        const todos = Array.from(ctx.window.document.querySelectorAll<HTMLElement>('[role^="menuitem"]')).find((item) => item.textContent === "Todos");
        act(() => todos?.click());
        expect(ctx.visits).toEqual([{ kind: "arcTodos" }]);
    });

    test("the wide frame has no More button", async () => {
        const ctx = await setup();
        await ctx.render({ route: { kind: "arcProjects" }, width: 900 });
        expect(more(ctx)).toBeNull();
        expect(current(ctx)).toEqual(["Projects"]);
    });
});

describe("arc frame New task", () => {
    test("the frame's own button shows on Home only, and is disabled without a create source", async () => {
        const ctx = await setup();
        await ctx.render({ route: { kind: "arcTasks" } });
        expect(ctx.window.document.querySelector(".arc-frame-new")).toBeNull();
        await ctx.render({ route: { kind: "arcHome" } });
        const button = ctx.window.document.querySelector<HTMLButtonElement>(".arc-frame-new");
        expect(button?.textContent).toBe("New task");
        expect(button?.disabled).toBe(true);
    });

    test("the body's opener shows the sheet with the starting title", async () => {
        const ctx = await setup();
        const source = {
            createTask: async () => ({ ok: false as const, reason: "unused" }),
            listProjects: async () => ({ ok: true as const, result: [] }),
        };
        await ctx.render({ route: { kind: "arcHome" }, createSource: source as never });
        act(() => ctx.window.document.querySelector<HTMLButtonElement>('[data-testid="body"]')?.click());
        const title = ctx.window.document.querySelector<HTMLInputElement>(".arc-create-form input");
        expect(title?.value).toBe("Draft");
    });
});

describe("arc frame pane switch", () => {
    const switchButton = (ctx: FrameContext) => ctx.window.document.querySelector<HTMLButtonElement>('[role="switch"]');

    test("row layout steps down: switch into More, then plus button, then small tabs", () => {
        expect(rowLayout(undefined)).toEqual({ switchInMore: false, plusOnly: false, largeTabs: true });
        expect(rowLayout(ROW_WIDTHS.switchInRow + 1).switchInMore).toBe(false);
        expect(rowLayout(ROW_WIDTHS.switchInRow).switchInMore).toBe(true);
        expect(rowLayout(ROW_WIDTHS.textButton).plusOnly).toBe(true);
        expect(rowLayout(ROW_WIDTHS.textButton + 1).plusOnly).toBe(false);
        expect(rowLayout(ROW_WIDTHS.largeTabs).largeTabs).toBe(false);
    });

    test("the switch is in the row on every tab and shares one value", async () => {
        const ctx = await setup();
        const toggles: number[] = [];
        for (const route of [{ kind: "arcHome" }, { kind: "arcTasks" }, { kind: "arcProjects" }, { kind: "arcTodos" }] as const) {
            await ctx.render({ route, width: 900, paneSwitch: { on: true, toggle: () => toggles.push(1) } });
            expect(switchButton(ctx)?.getAttribute("aria-checked")).toBe("true");
            expect(switchButton(ctx)?.closest(".arc-frame-end")).not.toBeNull();
        }
        act(() => switchButton(ctx)?.click());
        expect(toggles).toEqual([1]);
    });

    test("without a pane switch there is none", async () => {
        const ctx = await setup();
        await ctx.render({ route: { kind: "arcTasks" }, width: 900 });
        expect(switchButton(ctx)).toBeNull();
    });

    test("when narrow the switch moves into More as a checked entry", async () => {
        const ctx = await setup();
        const toggles: number[] = [];
        await ctx.render({ route: { kind: "arcTasks" }, width: 700, paneSwitch: { on: true, toggle: () => toggles.push(1) } });
        expect(switchButton(ctx)).toBeNull();
        expect(more(ctx)).not.toBeNull();
        await act(async () => { more(ctx)?.click(); });
        const entry = Array.from(ctx.window.document.querySelectorAll<HTMLElement>('[role="menuitemcheckbox"], [role="menuitem"]'))
            .find((item) => item.textContent?.includes("Open tasks in right pane"));
        expect(entry).toBeDefined();
        expect(entry?.getAttribute("aria-checked")).toBe("true");
        await act(async () => { entry?.click(); });
        expect(toggles).toEqual([1]);
    });
});
