import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { Window } from "happy-dom";
import { act } from "react";

import { ArcDesktopProvider } from "../../clients/ui/src/pages/arc/ArcDesktop.tsx";
import { TaskBodyEditor } from "../../clients/ui/src/pages/arc/TaskBodyEditor.tsx";
import { LiveTaskPage } from "../../clients/ui/src/pages/arc/task/LiveTaskPage.tsx";
import { TaskRelations } from "../../clients/ui/src/pages/arc/task/TaskRelations.tsx";
import type { ArcTaskPageSource } from "../../clients/ui/src/pages/arc/types.ts";
import { editorGlobals } from "./editor-dom.ts";
import type { Task } from "../../packages/arc/src/types.ts";

const source = {
    listProjects: async () => ({ items: [], nextCursor: null }),
    listComments: async () => ({ items: [{ id: 1, kind: "comment", commentKind: "decided", author: { kind: "user" }, createdAt: "2026-11-29T00:00:00Z", body: "Chart" }], nextCursor: null }),
    listEvents: async () => ({ items: [{ seq: 1, kind: "created", createdAt: "2026-11-29T00:00:00Z", payload: { title: "Chart" } }], nextCursor: null }),
    listBodyVersions: async () => ({ items: [{ version: 1, createdAt: "2026-11-29T00:00:00Z", author: { kind: "user" } }], nextCursor: null }),
} as unknown as ArcTaskPageSource;

const task = { id: "crow/ship/12", title: "Chart", status: "ready", priority: 0, project: null, parent: null, epic: null, epicName: null, archivedAt: null } as Task;

test("task menu Escape and title editing preserve focus and heading", async () => {
    const window = new Window({ url: "https://example.test" });
    window.document.documentElement.style.setProperty("--vera-space", "4px");
    const previous = new Map<string, PropertyDescriptor | undefined>();
    const globals = { window, document: window.document, navigator: window.navigator, HTMLElement: window.HTMLElement, Node: window.Node, Event: window.Event, IS_REACT_ACT_ENVIRONMENT: true };
    for (const [key, value] of Object.entries(globals)) {
        previous.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
        Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
    }
    const container = window.document.createElement("div");
    window.document.body.appendChild(container);
    const { createRoot } = await import("react-dom/client");
    const root = createRoot(container as unknown as HTMLElement);
    const pageSource = { ...source, listDependencies: async () => ({ items: [], nextCursor: null }), listTasks: async () => ({ items: [], nextCursor: null }), listTaskSessions: async () => ({ items: [], nextCursor: null }) } as unknown as ArcTaskPageSource;
    const page = <LiveTaskPage taskId={task.id} shortId="ship-12" source={pageSource} initialTask={task} />;
    try {
        await act(async () => { root.render(page); });
        const details = container.querySelector<HTMLDetailsElement>("details.arc-task-menu")!;
        const summary = details.querySelector<HTMLElement>("summary")!;
        details.open = true;
        const copy = details.querySelector<HTMLButtonElement>("button")!;
        copy.focus();
        await act(async () => { copy.dispatchEvent(new window.KeyboardEvent("keydown", { key: "Escape", bubbles: true })); });
        expect(details.open).toBe(false);
        expect(window.document.activeElement === summary).toBe(true);
        {
            expect(readFileSync("clients/ui/src/main.tsx", "utf8")).toContain('./styles/arc.css');
            const style = window.document.createElement("style");
            style.textContent = readFileSync("clients/ui/src/styles/arc.css", "utf8");
            window.document.head.appendChild(style);
            await act(async () => { root.render(<ArcDesktopProvider>{page}</ArcDesktopProvider>); });
            expect(container.querySelectorAll("h1").length).toBe(1);
            expect(window.getComputedStyle(container.querySelector("h1")!).position).not.toBe("absolute");
            const title = container.querySelector<HTMLButtonElement>(".arc-task-title-edit")!;
            await act(async () => { title.click(); });
            expect(container.querySelectorAll("h1").length).toBe(1);
            expect(container.querySelector("h1")?.textContent).toBe("Chart");
            const headingStyle = window.getComputedStyle(container.querySelector("h1")!);
            expect(headingStyle.position).toBe("absolute");
            expect(headingStyle.width).toBe("calc(4px * 0.25)");
            expect(headingStyle.height).toBe("calc(4px * 0.25)");
            expect(headingStyle.overflow).toBe("hidden");
            expect(headingStyle.clip).toBe("rect(0, 0, 0, 0)");
            const input = container.querySelector<HTMLInputElement>('input[aria-label="Task title"]')!;
            await act(async () => { input.dispatchEvent(new window.KeyboardEvent("keydown", { key: "Escape", bubbles: true })); });
            expect(container.querySelectorAll("h1").length).toBe(1);
            expect(window.getComputedStyle(container.querySelector("h1")!).position).not.toBe("absolute");
            style.remove();
        }
    } finally {
        await act(async () => { root.unmount(); });
        await window.happyDOM.close();
        for (const [key, descriptor] of previous) {
            if (descriptor) Object.defineProperty(globalThis, key, descriptor);
            else Reflect.deleteProperty(globalThis, key);
        }
    }
});

test("dependency add returns focus on success and failure without reclaiming moved focus", async () => {
    const window = new Window({ url: "https://example.test" });
    const previous = new Map<string, PropertyDescriptor | undefined>();
    const globals = { window, document: window.document, navigator: window.navigator, HTMLElement: window.HTMLElement, Node: window.Node, Event: window.Event, IS_REACT_ACT_ENVIRONMENT: true };
    for (const [key, value] of Object.entries(globals)) {
        previous.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
        Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
    }
    const container = window.document.createElement("div");
    window.document.body.appendChild(container);
    const { createRoot } = await import("react-dom/client");
    const root = createRoot(container as unknown as HTMLElement);
    let resolve: (() => void) | undefined;
    let reject: ((error: Error) => void) | undefined;
    const pageSource = { ...source, listDependencies: async () => ({ items: [], nextCursor: null }), listTasks: async () => ({ items: [], nextCursor: null }), listTaskSessions: async () => ({ items: [], nextCursor: null }), addDependency: () => new Promise<void>((done, fail) => { resolve = done; reject = fail; }) } as unknown as ArcTaskPageSource;
    try {
        await act(async () => { root.render(<><TaskRelations taskId={task.id} source={pageSource} /><button>Other</button></>); });
        const input = container.querySelector<HTMLInputElement>('input[aria-label="Dependency task ID"]')!;
        const submit = input.closest("form")!.querySelector<HTMLButtonElement>('button[type="submit"]')!;
        const other = Array.from(container.querySelectorAll("button")).find((item) => item.textContent === "Other")!;
        const start = async () => {
            await act(async () => { Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value")!.set!.call(input, "ship-14"); input.dispatchEvent(new window.Event("input", { bubbles: true })); });
            submit.focus();
            await act(async () => { input.closest("form")!.dispatchEvent(new window.Event("submit", { bubbles: true, cancelable: true })); });
            submit.disabled = false;
            submit.blur();
            submit.disabled = true;
        };
        await start();
        await act(async () => { reject?.(new Error("Offline")); });
        expect(window.document.activeElement === input).toBe(true);
        await start();
        await act(async () => { resolve?.(); });
        expect(window.document.activeElement === input).toBe(true);
        await start();
        other.focus();
        other.blur();
        await act(async () => { reject?.(new Error("Offline")); });
        expect(window.document.activeElement === window.document.body).toBe(true);
    } finally {
        await act(async () => { root.unmount(); });
        await window.happyDOM.close();
        for (const [key, descriptor] of previous) {
            if (descriptor) Object.defineProperty(globalThis, key, descriptor);
            else Reflect.deleteProperty(globalThis, key);
        }
    }
});

test("dependency removal restores focus to the appropriate control", async () => {
    const window = new Window({ url: "https://example.test" });
    const previous = new Map<string, PropertyDescriptor | undefined>();
    const globals = { window, document: window.document, navigator: window.navigator, HTMLElement: window.HTMLElement, Node: window.Node, Event: window.Event, IS_REACT_ACT_ENVIRONMENT: true };
    for (const [key, value] of Object.entries(globals)) {
        previous.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
        Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
    }
    const container = window.document.createElement("div");
    window.document.body.appendChild(container);
    const { createRoot } = await import("react-dom/client");
    const root = createRoot(container as unknown as HTMLElement);
    let items = [13, 14, 15].map((id) => ({ id: `crow/ship/${id}`, shortId: `ship-${id}`, title: `Task ${id}`, status: "ready" }));
    let resolve: (() => void) | undefined;
    let reject: ((error: Error) => void) | undefined;
    const pageSource = {
        ...source,
        listDependencies: async () => ({ items: [...items], nextCursor: null }),
        listTasks: async () => ({ items: [], nextCursor: null }),
        listTaskSessions: async () => ({ items: [], nextCursor: null }),
        removeDependency: (_taskId: string, id: string) => new Promise<void>((done, fail) => {
            resolve = () => { items = items.filter((item) => item.id !== id); done(); };
            reject = fail;
        }),
    } as unknown as ArcTaskPageSource;
    try {
        await act(async () => { root.render(<><TaskRelations taskId={task.id} source={pageSource} /><button>Other</button></>); });
        const remove = (id: number) => container.querySelector<HTMLButtonElement>(`button[aria-label="Remove dependency ship-${id}"]`)!;
        const input = container.querySelector<HTMLInputElement>('input[aria-label="Dependency task ID"]')!;
        const other = Array.from(container.querySelectorAll("button")).find((item) => item.textContent === "Other")!;
        const start = async (id: number) => {
            const button = remove(id);
            button.focus();
            await act(async () => { button.click(); });
            button.disabled = false;
            button.blur();
            button.disabled = true;
        };
        await start(14);
        await act(async () => { reject?.(new Error("Offline")); });
        expect(window.document.activeElement === remove(14)).toBe(true);
        await start(14);
        await act(async () => { resolve?.(); });
        expect(window.document.activeElement === remove(15)).toBe(true);
        await start(15);
        await act(async () => { resolve?.(); });
        expect(window.document.activeElement === remove(13)).toBe(true);
        await start(13);
        other.focus();
        other.blur();
        await act(async () => { reject?.(new Error("Offline")); });
        expect(window.document.activeElement === window.document.body).toBe(true);
        await start(13);
        await act(async () => { resolve?.(); });
        expect(window.document.activeElement === input).toBe(true);
    } finally {
        await act(async () => { root.unmount(); });
        await window.happyDOM.close();
        for (const [key, descriptor] of previous) {
            if (descriptor) Object.defineProperty(globalThis, key, descriptor);
            else Reflect.deleteProperty(globalThis, key);
        }
    }
});

test("body save returns keyboard focus on success and conflict without reclaiming moved focus", async () => {
    const window = new Window({ url: "https://example.test" });
    const previous = new Map<string, PropertyDescriptor | undefined>();
    const globals = { ...editorGlobals(window), window, document: window.document, navigator: window.navigator, HTMLElement: window.HTMLElement, Node: window.Node, Event: window.Event, IS_REACT_ACT_ENVIRONMENT: true };
    for (const [key, value] of Object.entries(globals)) {
        previous.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
        Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
    }
    const container = window.document.createElement("div");
    window.document.body.appendChild(container);
    const { createRoot } = await import("react-dom/client");
    const root = createRoot(container as unknown as HTMLElement);
    let resolve: ((value: { body: string; bodyVersion: number }) => void) | undefined;
    let reject: ((error: Error) => void) | undefined;
    const onSave = () => new Promise<{ body: string; bodyVersion: number }>((done, fail) => { resolve = done; reject = fail; });
    try {
        await act(async () => { root.render(<><TaskBodyEditor taskId={task.id} body="Original" bodyVersion={1} onSave={onSave} /><button>Other</button></>); });
        const textarea = container.querySelector<HTMLTextAreaElement>('textarea[aria-label="Task body"]')!;
        const save = Array.from(container.querySelectorAll("button")).find((item) => item.textContent === "Save")!;
        const other = Array.from(container.querySelectorAll("button")).find((item) => item.textContent === "Other")!;
        const edit = async (value: string) => { await act(async () => { Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, "value")!.set!.call(textarea, value); textarea.dispatchEvent(new window.Event("input", { bubbles: true })); }); };
        const start = async () => {
            save.focus();
            await act(async () => {
                save.dispatchEvent(new window.KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
                save.click();
                save.dispatchEvent(new window.KeyboardEvent("keyup", { key: "Enter", bubbles: true }));
            });
            save.disabled = false;
            save.blur();
            save.disabled = true;
        };
        await edit("First");
        await start();
        await act(async () => { reject?.(new Error("Conflict")); });
        expect(window.document.activeElement === textarea).toBe(true);
        await edit("Second");
        await start();
        await act(async () => { resolve?.({ body: "Second", bodyVersion: 2 }); });
        expect(window.document.activeElement === textarea).toBe(true);
        await edit("Third");
        await start();
        other.focus();
        other.blur();
        await act(async () => { reject?.(new Error("Conflict")); });
        expect(window.document.activeElement === window.document.body).toBe(true);
    } finally {
        await act(async () => { root.unmount(); });
        await window.happyDOM.close();
        for (const [key, descriptor] of previous) {
            if (descriptor) Object.defineProperty(globalThis, key, descriptor);
            else Reflect.deleteProperty(globalThis, key);
        }
    }
});
