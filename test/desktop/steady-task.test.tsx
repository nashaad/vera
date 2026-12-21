import { afterEach, expect, test } from "bun:test";
import { Window } from "happy-dom";
import { act } from "react";
import type { Root } from "react-dom/client";

import { SteadyTask } from "../../clients/ui/src/pages/arc/SteadyTask.tsx";
import { editorGlobals } from "./editor-dom.ts";

interface Harness {
    readonly window: Window;
    readonly container: HTMLElement;
    // Task ids whose page shows a loading line.
    readonly loading: Set<string>;
    // Task ids that render an error with no loading line.
    readonly failed: Set<string>;
    show(taskId: string): Promise<void>;
    mounted(): string[];
    visible(): string[];
}

let cleanup: (() => Promise<void>) | undefined;

afterEach(async () => {
    await cleanup?.();
    cleanup = undefined;
});

async function setup(): Promise<Harness> {
    const window = new Window({ url: "https://example.test/" });
    const globals: Record<string, unknown> = {
        ...editorGlobals(window), window, document: window.document, navigator: window.navigator,
        HTMLElement: window.HTMLElement, Node: window.Node, Event: window.Event, CustomEvent: window.CustomEvent,
        KeyboardEvent: window.KeyboardEvent, MouseEvent: window.MouseEvent, MutationObserver: window.MutationObserver,
        IS_REACT_ACT_ENVIRONMENT: true,
        requestAnimationFrame: window.requestAnimationFrame.bind(window),
        cancelAnimationFrame: window.cancelAnimationFrame.bind(window),
        getComputedStyle: window.getComputedStyle.bind(window),
        IntersectionObserver: undefined, ResizeObserver: undefined,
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
    const loading = new Set<string>();
    const failed = new Set<string>();
    const page = (taskId: string) => {
        if (failed.has(taskId)) return <p role="alert">Task not found.</p>;
        return <section data-task={taskId}>
            <h1>Task {taskId}</h1>
            {loading.has(taskId) ? <p data-loading="">Loading task.</p> : null}
        </section>;
    };
    const harness: Harness = {
        window, container, loading, failed,
        show: async (taskId) => {
            await act(async () => {
                root.render(<SteadyTask taskId={taskId}>{page}</SteadyTask>);
            });
        },
        mounted: () => Array.from(container.querySelectorAll<HTMLElement>("[data-task]"), (node) => node.dataset.task ?? ""),
        visible: () => Array.from(container.querySelectorAll<HTMLElement>(".steady-task-slot:not([inert]) [data-task]"), (node) => node.dataset.task ?? ""),
    };
    cleanup = async () => {
        await act(async () => root.unmount());
        container.remove();
        for (const [key, descriptor] of previous) {
            if (descriptor === undefined) Reflect.deleteProperty(globalThis, key);
            else Object.defineProperty(globalThis, key, descriptor);
        }
    };
    return harness;
}

// Lets a MutationObserver callback and a timer run inside act.
async function settle(ms: number) {
    await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, ms));
    });
}

test("the earlier task stays visible while the next one loads, then swaps", async () => {
    const page = await setup();
    await page.show("A");
    page.loading.add("B");
    await page.show("B");
    expect(page.visible()).toEqual(["A"]);
    expect(page.mounted()).toEqual(["A", "B"]);

    page.loading.delete("B");
    await page.show("B");
    await settle(10);
    expect(page.visible()).toEqual(["B"]);
    expect(page.mounted()).toEqual(["B"]);
});

test("the next task is shown after the time limit when its loading never ends", async () => {
    const page = await setup();
    await page.show("A");
    page.loading.add("B");
    await page.show("B");
    expect(page.visible()).toEqual(["A"]);

    await settle(300);
    expect(page.visible()).toEqual(["B"]);
    expect(page.mounted()).toEqual(["B"]);
});

test("the first task stays hidden until it has loaded", async () => {
    const page = await setup();
    page.loading.add("A");
    await page.show("A");
    expect(page.visible()).toEqual([]);
    expect(page.mounted()).toEqual(["A"]);

    page.loading.delete("A");
    await page.show("A");
    await settle(10);
    expect(page.visible()).toEqual(["A"]);
});

test("clicking A, B, then C before B loads leaves only C mounted", async () => {
    const page = await setup();
    await page.show("A");
    page.loading.add("B");
    await page.show("B");
    expect(page.visible()).toEqual(["A"]);

    await page.show("C");
    await settle(10);
    expect(page.visible()).toEqual(["C"]);
    expect(page.mounted()).toEqual(["C"]);
});

test("an error without a loading line shows at once", async () => {
    const page = await setup();
    await page.show("A");
    page.failed.add("missing");
    await page.show("missing");
    expect(page.visible()).toEqual([]);
    expect(page.container.querySelector("[role='alert']")?.textContent).toBe("Task not found.");
    expect(page.container.querySelector(".steady-task-slot:not([inert])")?.textContent).toBe("Task not found.");
});
