import { expect, test } from "bun:test";
import { Window } from "happy-dom";
import { act } from "react";
import { renderToStaticMarkup } from "react-dom/server";

import { ArcDesktopProvider } from "../../clients/ui/src/pages/arc/ArcDesktop.tsx";
import { TaskActivity } from "../../clients/ui/src/pages/arc/task/TaskActivity.tsx";
import { TaskBodyEditor } from "../../clients/ui/src/pages/arc/TaskBodyEditor.tsx";
import { LiveTaskPage } from "../../clients/ui/src/pages/arc/task/LiveTaskPage.tsx";
import { ArcSourcesProvider } from "../../clients/ui/src/pages/arc/sources.tsx";
import { TaskFields } from "../../clients/ui/src/pages/arc/task/TaskFields.tsx";
import { TaskHistory } from "../../clients/ui/src/pages/arc/task/TaskHistory.tsx";
import { TaskRelations } from "../../clients/ui/src/pages/arc/task/TaskRelations.tsx";
import { currentToasts } from "../../clients/ui/src/overlays/toasts.ts";
import type { ArcTaskPageSource } from "../../clients/ui/src/pages/arc/types.ts";
import type { Task } from "../../packages/arc/src/types.ts";

const source = {
    listProjects: async () => ({ items: [], nextCursor: null }),
    listComments: async () => ({ items: [{ id: 1, kind: "comment", commentKind: "decided", author: { kind: "user" }, createdAt: "2026-11-29T00:00:00Z", body: "Chart" }], nextCursor: null }),
    listEvents: async () => ({ items: [{ seq: 1, kind: "created", createdAt: "2026-11-29T00:00:00Z", payload: { title: "Chart" } }], nextCursor: null }),
    listBodyVersions: async () => ({ items: [{ version: 1, createdAt: "2026-11-29T00:00:00Z", author: { kind: "user" } }], nextCursor: null }),
} as unknown as ArcTaskPageSource;

const task = { id: "crow/ship/12", title: "Chart", status: "ready", priority: 0, project: null, parent: null, epic: null, epicName: null, archivedAt: null } as Task;

test("task reloads its status after availability returns", async () => {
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
    let loads = 0;
    const pageSource = {
        ...source,
        getTask: async () => { loads++; return { ...task, status: "in_progress" }; },
        transitionTask: async () => { throw new Error("Connection lost"); },
        listDependencies: async () => ({ items: [], nextCursor: null }),
        listTasks: async () => ({ items: [], nextCursor: null }),
        listTaskSessions: async () => ({ items: [], nextCursor: null }),
    } as unknown as ArcTaskPageSource;
    const render = (state: "ready" | "pending") => <ArcSourcesProvider sources={{ availability: { state } }}>
        <LiveTaskPage taskId={task.id} shortId="ship-12" source={pageSource} initialTask={task} />
    </ArcSourcesProvider>;
    try {
        await act(async () => { root.render(render("ready")); });
        expect(loads).toBe(0);
        const status = container.querySelector<HTMLSelectElement>('select[aria-label="Status"]')!;
        await act(async () => { status.value = "start"; status.dispatchEvent(new window.Event("change", { bubbles: true })); });
        expect(container.textContent).toContain("Connection lost");
        await act(async () => { root.render(render("pending")); });
        await act(async () => { root.render(render("ready")); });
        expect(loads).toBe(1);
        expect(container.textContent).toContain("In progress");
        expect(container.textContent).not.toContain("Connection lost");
    } finally {
        await act(async () => { root.unmount(); });
        await window.happyDOM.close();
        for (const [key, descriptor] of previous) {
            if (descriptor) Object.defineProperty(globalThis, key, descriptor);
            else Reflect.deleteProperty(globalThis, key);
        }
    }
});

test("comment refresh guards uncertain writes and dependency and copy give feedback", async () => {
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
    let writes = 0;
    let failRefresh = false;
    const pageSource = {
        ...source,
        listComments: async () => { if (failRefresh) throw new Error("Offline"); return { items: [], nextCursor: null }; },
        addComment: async () => { writes++; throw Object.assign(new Error("Lost"), { outcomeUnknown: true }); },
        listDependencies: async () => ({ items: [{ id: "crow/ship/13", shortId: "ship-13", title: "Sail", status: "ready" }], nextCursor: null }),
        addDependency: async () => {},
        listTasks: async () => ({ items: [], nextCursor: null }),
        listTaskSessions: async () => ({ items: [], nextCursor: null }),
    } as unknown as ArcTaskPageSource;
    const button = (label: string) => [...container.querySelectorAll("button")].find((item) => item.textContent === label)!;
    try {
        await act(async () => { root.render(<><ArcDesktopProvider><TaskActivity taskId={task.id} source={pageSource} /></ArcDesktopProvider><TaskRelations taskId={task.id} source={pageSource} /><LiveTaskPage taskId={task.id} shortId="ship-12" source={pageSource} initialTask={task} /></>); });
        const textarea = container.querySelector("textarea")!;
        await act(async () => { Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, "value")!.set!.call(textarea, "Keep this"); textarea.dispatchEvent(new window.Event("input", { bubbles: true })); });
        await act(async () => { textarea.closest("form")!.dispatchEvent(new window.Event("submit", { bubbles: true, cancelable: true })); });
        expect(writes).toBe(1);
        expect(textarea.value).toBe("Keep this");
        expect(button("Add comment").disabled).toBe(true);
        failRefresh = true;
        await act(async () => { button("Refresh comments").click(); });
        expect(container.textContent).toContain("Refresh failed");
        expect(button("Add comment").disabled).toBe(true);
        failRefresh = false;
        await act(async () => { button("Refresh comments").click(); });
        expect(container.textContent).toContain("Comments refreshed");
        expect(button("Add comment").disabled).toBe(false);
        const input = container.querySelector<HTMLInputElement>('input[aria-label="Dependency task ID"]')!;
        await act(async () => { Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value")!.set!.call(input, "ship-13"); input.dispatchEvent(new window.Event("input", { bubbles: true })); });
        await act(async () => { input.closest("form")!.dispatchEvent(new window.Event("submit", { bubbles: true, cancelable: true })); });
        expect(container.textContent).toContain("Dependency was already present.");
        await act(async () => { Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value")!.set!.call(input, "ship-14"); input.dispatchEvent(new window.Event("input", { bubbles: true })); });
        await act(async () => { input.closest("form")!.dispatchEvent(new window.Event("submit", { bubbles: true, cancelable: true })); });
        expect(container.textContent).toContain("Dependency added or already present.");
        Object.defineProperty(window.navigator, "clipboard", { configurable: true, value: { writeText: async () => {} } });
        await act(async () => { button("Copy ID").click(); });
        expect(currentToasts().some((toast) => toast.text === "ID copied")).toBe(true);
    } finally {
        await act(async () => { root.unmount(); });
        await window.happyDOM.close();
        for (const [key, descriptor] of previous) {
            if (descriptor) Object.defineProperty(globalThis, key, descriptor);
            else Reflect.deleteProperty(globalThis, key);
        }
    }
});

test("title Escape and asynchronous saves restore focus without taking it from another control", async () => {
    const window = new Window({ url: "https://example.test" });
    const previous = new Map<string, PropertyDescriptor | undefined>();
    const globals = { window, document: window.document, navigator: window.navigator, HTMLElement: window.HTMLElement, HTMLButtonElement: window.HTMLButtonElement, Node: window.Node, Event: window.Event, MouseEvent: window.MouseEvent, getComputedStyle: window.getComputedStyle.bind(window), IS_REACT_ACT_ENVIRONMENT: true };
    for (const [key, value] of Object.entries(globals)) {
        previous.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
        Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
    }
    const container = window.document.createElement("div");
    window.document.body.appendChild(container);
    const { createRoot } = await import("react-dom/client");
    const root = createRoot(container as unknown as HTMLElement);
    let resolveUpdate: ((value: Task) => void) | undefined;
    let rejectUpdate: ((error: Error) => void) | undefined;
    const pageSource = { ...source, updateTask: () => new Promise<Task>((resolve, reject) => { resolveUpdate = resolve; rejectUpdate = reject; }) } as unknown as ArcTaskPageSource;
    try {
        await act(async () => { root.render(<ArcDesktopProvider><ArcSourcesProvider sources={{}}><LiveTaskPage taskId={task.id} shortId="ship-12" source={pageSource} initialTask={task} /></ArcSourcesProvider></ArcDesktopProvider>); });
        const titleButton = () => container.querySelector<HTMLButtonElement>(".arc-task-title-edit")!;
        await act(async () => { titleButton().focus(); titleButton().click(); });
        const input = container.querySelector<HTMLInputElement>('input[aria-label="Task title"]')!;
        await act(async () => { input.dispatchEvent(new window.KeyboardEvent("keydown", { key: "Escape", bubbles: true })); });
        expect(window.document.activeElement).toBe(titleButton());
        await act(async () => { titleButton().click(); });
        const edit = container.querySelector<HTMLInputElement>('input[aria-label="Task title"]')!;
        await act(async () => { Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value")!.set!.call(edit, "New chart"); edit.dispatchEvent(new window.Event("input", { bubbles: true })); });
        await act(async () => { edit.closest("form")!.dispatchEvent(new window.Event("submit", { bubbles: true, cancelable: true })); });
        const activity = container.querySelector<HTMLButtonElement>('[role="tab"]:not([aria-selected="true"])')!;
        activity.focus();
        await act(async () => { resolveUpdate?.({ ...task, title: "New chart" }); });
        expect(window.document.activeElement).toBe(activity);
        const priority = container.querySelector<HTMLButtonElement>('button[aria-label="Priority"]')!;
        await act(async () => { priority.focus(); priority.click(); });
        const option = Array.from(container.querySelectorAll<HTMLButtonElement>('[role="menuitemradio"]')).find((item) => item.textContent === "P1")!;
        // Native clicks can flush microtasks between capture and bubble listeners.
        const scheduled: VoidFunction[] = [];
        const enqueue = globalThis.queueMicrotask;
        globalThis.queueMicrotask = (callback) => { scheduled.push(callback); };
        try {
            option.addEventListener("click", () => { for (const callback of scheduled.splice(0)) callback(); }, { once: true });
            await act(async () => {
                option.dispatchEvent(new window.PointerEvent("pointerdown", { bubbles: true }));
                option.dispatchEvent(new window.MouseEvent("mousedown", { bubbles: true }));
                option.focus();
                option.dispatchEvent(new window.PointerEvent("pointerup", { bubbles: true }));
                option.dispatchEvent(new window.MouseEvent("mouseup", { bubbles: true }));
                option.dispatchEvent(new window.MouseEvent("click", { bubbles: true, detail: 1 }));
                globalThis.queueMicrotask = enqueue;
                for (const callback of scheduled.splice(0)) enqueue(callback);
            });
        } finally {
            globalThis.queueMicrotask = enqueue;
        }
        // Happy DOM keeps focus on a button when it becomes disabled.
        priority.disabled = false;
        priority.blur();
        priority.disabled = true;
        expect(window.document.activeElement).toBe(window.document.body);
        await act(async () => { resolveUpdate?.({ ...task, title: "New chart", priority: 1 }); });
        expect(window.document.activeElement === priority).toBe(true);
        await act(async () => { priority.click(); });
        const nextOption = Array.from(container.querySelectorAll<HTMLButtonElement>('[role="menuitemradio"]')).find((item) => item.textContent === "P2")!;
        await act(async () => { nextOption.click(); });
        activity.focus();
        activity.blur();
        expect(window.document.activeElement).toBe(window.document.body);
        await act(async () => { resolveUpdate?.({ ...task, title: "New chart", priority: 2 }); });
        expect(window.document.activeElement).toBe(window.document.body);
        await act(async () => { titleButton().click(); });
        const failedEdit = container.querySelector<HTMLInputElement>('input[aria-label="Task title"]')!;
        await act(async () => { Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value")!.set!.call(failedEdit, "Failed title"); failedEdit.dispatchEvent(new window.Event("input", { bubbles: true })); });
        const save = failedEdit.closest("form")!.querySelector<HTMLButtonElement>('button[type="submit"]')!;
        save.focus();
        await act(async () => { failedEdit.closest("form")!.dispatchEvent(new window.Event("submit", { bubbles: true, cancelable: true })); });
        await act(async () => { rejectUpdate?.(new Error("Save failed")); });
        expect(window.document.activeElement).toBe(failedEdit);
        await act(async () => { failedEdit.closest("form")!.dispatchEvent(new window.Event("submit", { bubbles: true, cancelable: true })); });
        await act(async () => { resolveUpdate?.({ ...task, title: "Failed title" }); });
        expect(window.document.activeElement).toBe(titleButton());
    } finally {
        await act(async () => { root.unmount(); });
        await window.happyDOM.close();
        for (const [key, descriptor] of previous) {
            if (descriptor) Object.defineProperty(globalThis, key, descriptor);
            else Reflect.deleteProperty(globalThis, key);
        }
    }
});

test("deferred comment save does not reclaim focus after it moves and blurs", async () => {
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
    const pageSource = { ...source, addComment: () => new Promise<void>((done) => { resolve = done; }) } as unknown as ArcTaskPageSource;
    try {
        await act(async () => { root.render(<><TaskActivity taskId={task.id} source={pageSource} /><button>Other</button></>); });
        const textarea = container.querySelector("textarea")!;
        await act(async () => { Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, "value")!.set!.call(textarea, "A comment"); textarea.dispatchEvent(new window.Event("input", { bubbles: true })); });
        textarea.focus();
        await act(async () => { textarea.closest("form")!.dispatchEvent(new window.Event("submit", { bubbles: true, cancelable: true })); });
        const other = Array.from(container.querySelectorAll("button")).find((item) => item.textContent === "Other")!;
        other.focus();
        expect(window.document.activeElement).toBe(other);
        other.blur();
        expect(window.document.activeElement).toBe(window.document.body);
        await act(async () => { resolve?.(); });
        expect(window.document.activeElement).toBe(window.document.body);
        await act(async () => { Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, "value")!.set!.call(textarea, "Another comment"); textarea.dispatchEvent(new window.Event("input", { bubbles: true })); });
        const submit = textarea.closest("form")!.querySelector<HTMLButtonElement>('button[type="submit"]')!;
        await act(async () => { submit.focus(); textarea.closest("form")!.dispatchEvent(new window.Event("submit", { bubbles: true, cancelable: true })); });
        await act(async () => { resolve?.(); });
        expect(window.document.activeElement).toBe(textarea);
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
        expect(window.document.activeElement).toBe(remove(14));
        await start(14);
        await act(async () => { resolve?.(); });
        expect(window.document.activeElement).toBe(remove(15));
        await start(15);
        await act(async () => { resolve?.(); });
        expect(window.document.activeElement).toBe(remove(13));
        await start(13);
        other.focus();
        other.blur();
        await act(async () => { reject?.(new Error("Offline")); });
        expect(window.document.activeElement).toBe(window.document.body);
        await start(13);
        await act(async () => { resolve?.(); });
        expect(window.document.activeElement).toBe(input);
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
    const globals = { window, document: window.document, navigator: window.navigator, HTMLElement: window.HTMLElement, Node: window.Node, Event: window.Event, IS_REACT_ACT_ENVIRONMENT: true };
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

test("stored on uses desktop row metadata and keeps the web badge", () => {
    const fields = <TaskFields task={task} source={source} actions={{} as never} busy={false} place="Ship" />;
    expect(renderToStaticMarkup(<ArcDesktopProvider>{fields}</ArcDesktopProvider>)).toContain('<span class="arc-meta">Stored on: Ship</span>');
    expect(renderToStaticMarkup(fields)).toContain('<span class="badge">Stored on: Ship</span>');
});

test("activity field and history keep accessible controls and even separator spacing", async () => {
    const window = new Window({ url: "https://example.test" });
    const previous = new Map<string, PropertyDescriptor | undefined>();
    const globals = { window, document: window.document, navigator: window.navigator, HTMLElement: window.HTMLElement, HTMLButtonElement: window.HTMLButtonElement, Node: window.Node, Event: window.Event, MouseEvent: window.MouseEvent, getComputedStyle: window.getComputedStyle.bind(window), IS_REACT_ACT_ENVIRONMENT: true };
    for (const [key, value] of Object.entries(globals)) {
        previous.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
        Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
    }
    const container = window.document.createElement("div");
    window.document.body.appendChild(container);
    const { createRoot } = await import("react-dom/client");
    const root = createRoot(container as unknown as HTMLElement);
    try {
        await act(async () => { root.render(<ArcDesktopProvider><TaskActivity taskId={task.id} source={source} /><TaskHistory taskId={task.id} source={source} /></ArcDesktopProvider>); });
        const trigger = container.querySelector<HTMLButtonElement>('button[aria-label="Comment kind"]')!;
        const field = trigger.closest(".arc-comment-kind")!;
        expect(field.tagName).toBe("DIV");
        expect(trigger.closest("label")).toBeNull();
        expect(field.querySelector("span")?.textContent).toBe("Comment kind");
        await act(async () => { (field.querySelector("span") as HTMLElement).click(); });
        expect(trigger.getAttribute("aria-expanded")).toBe("false");
        await act(async () => { trigger.click(); });
        expect(trigger.getAttribute("aria-expanded")).toBe("true");
        expect(container.querySelector('[role="menu"][aria-label="Comment kind choices"]')).not.toBeNull();
        for (const meta of container.querySelectorAll(".arc-meta:has(time)")) {
            expect(meta.childNodes.length).toBe(1);
            expect(meta.textContent).toMatch(/ · .* · | · /);
            expect(meta.querySelector("time")?.previousSibling?.textContent?.endsWith(" · ")).toBe(true);
        }
        expect(container.querySelectorAll(".arc-meta:has(time)").length).toBe(2);
        const details = container.querySelector("details")!;
        await act(async () => { details.open = true; details.dispatchEvent(new window.Event("toggle")); });
        const version = container.querySelector<HTMLButtonElement>('.arc-detail-list button[aria-pressed]')!;
        expect(version.children.length).toBe(1);
        expect(version.textContent).toMatch(/^Version 1 · .+ · user$/);
        expect(version.querySelector("time")?.previousSibling?.textContent?.endsWith(" · ")).toBe(true);
        await act(async () => { root.render(<TaskActivity taskId={task.id} source={source} />); });
        const select = container.querySelector<HTMLSelectElement>('select[aria-label="Comment kind"]')!;
        expect(select.closest("label")?.textContent).toContain("Comment kind");
        expect(select.closest("label")?.control).toBe(select);
    } finally {
        await act(async () => { root.unmount(); });
        await window.happyDOM.close();
        for (const [key, descriptor] of previous) {
            if (descriptor) Object.defineProperty(globalThis, key, descriptor);
            else Reflect.deleteProperty(globalThis, key);
        }
    }
});
