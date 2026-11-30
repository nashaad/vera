import { expect, test } from "bun:test";
import { act, createElement } from "react";
import { Window } from "happy-dom";
import { renderToStaticMarkup } from "react-dom/server";

import type { ArcTaskSummary, Task } from "../../packages/arc/src/types.ts";
import { ArcTodosPage } from "../../clients/ui/src/pages/arc/TodosPage.tsx";
import { defaultArcDisplay } from "../../clients/ui/src/pages/arc/helpers.ts";
import { TaskPageList } from "../../clients/ui/src/pages/arc/task/paged-list.ts";
import { TodoPageController } from "../../clients/ui/src/pages/arc/todos/controller.ts";
import { visibleTodoRows } from "../../clients/ui/src/pages/arc/todos/rows.ts";
import type { ArcTodosPageSource } from "../../clients/ui/src/pages/arc/types.ts";

function row(id: string, status: "ready" | "done", place = "Cloud"): ArcTaskSummary {
    return {
        id, shortId: id, place, number: 1, kind: "todo", title: id,
        bodyVersion: 1, status, priority: 2, topic: "", project: null, projectName: null, epic: null, epicName: null,
        parent: null, assignee: null, dueAt: null, createdAt: "2026-01-01T00:00:00Z",
        updatedAt: "2026-01-01T00:00:00Z", createdSession: null, archivedAt: null,
    };
}

test("todo lists request 50 per page and stop at 200", async () => {
    const requests: number[] = [];
    const list = new TaskPageList<ArcTaskSummary>(async (cursor, limit) => {
        requests.push(limit);
        const start = cursor ? Number(cursor) : 0;
        return { items: Array.from({ length: limit }, (_, index) => row(String(start + index), "ready")), nextCursor: String(start + limit) };
    }, 50, 200, (item) => item.id);
    await list.load();
    for (let i = 0; i < 5; i++) await list.loadMore();
    expect(requests).toEqual([50, 50, 50, 50]);
    expect(list.snapshot().items).toHaveLength(200);
    expect(list.snapshot().capped).toBe(true);
});

test("Stored on filters both loaded lists", () => {
    const rows = [row("crow", "ready", "Mac"), row("parrot", "done", "Mac"), row("cat", "ready", "Mini")];
    expect(visibleTodoRows(rows, "ready", "Mac").map((item) => item.id)).toEqual(["crow"]);
    expect(visibleTodoRows(rows, "done", "Mac").map((item) => item.id)).toEqual(["parrot"]);
    expect(visibleTodoRows(rows, "ready", "Mini").map((item) => item.id)).toEqual(["cat"]);
});

test("the live controller fetches Done only on opening and moves checked rows", async () => {
    const records = new Map<string, ArcTaskSummary>([["crow", row("crow", "ready", "Mac")]]);
    const requests: string[] = [];
    const source: ArcTodosPageSource = {
        listTodos: async (options) => {
            requests.push(String(options?.status));
            return { items: [...records.values()].filter((item) => item.status === options?.status), nextCursor: null };
        },
        createTodo: async (input) => {
            const created = row(input.title, "ready", "Mac");
            records.set(created.id, created);
            return { ...created, body: "" };
        },
        updateTodo: async (id, patch) => {
            const updated = { ...records.get(id)!, status: patch.status! };
            records.set(id, updated);
            return { ...updated, body: "" };
        },
    };
    const controller = new TodoPageController(source);
    await controller.start();
    expect(requests).toEqual(["ready"]);
    const first = controller.snapshot().open.items[0]!;
    await controller.toggle(first, true);
    expect(controller.snapshot().open.items).toEqual([]);
    expect(requests).toEqual(["ready"]);
    controller.setDoneOpen(true);
    await Promise.resolve();
    expect(requests).toEqual(["ready", "done"]);
    expect(controller.snapshot().done.items.map((item) => item.id)).toEqual(["crow"]);
    await controller.toggle(controller.snapshot().done.items[0]!, false);
    expect(controller.snapshot().done.items).toEqual([]);
    expect(controller.snapshot().open.items.map((item) => item.id)).toEqual(["crow"]);
    expect(requests).toEqual(["ready", "done"]);
    expect(await controller.add("  parrot  ")).toBe(true);
    expect(controller.snapshot().open.items.map((item) => item.title)).toEqual(["parrot", "crow"]);
    controller.dispose();
});

test("many writes remain bounded without revealing an old loaded row", async () => {
    const first = row("crow", "ready");
    let count = 0;
    const source: ArcTodosPageSource = {
        listTodos: async (options) => ({ items: options?.status === "ready" ? [first] : [], nextCursor: null }),
        createTodo: async (): Promise<Task> => ({ ...row(`new-${++count}`, "ready"), body: "" }),
        updateTodo: async (id, patch): Promise<Task> => ({ ...row(id, patch.status!), body: "" }),
    };
    const controller = new TodoPageController(source);
    await controller.start();
    await controller.toggle(first, true);
    for (let index = 0; index < 450; index++) {
        await controller.add(`new-${index}`);
    }
    expect(controller.snapshot().open.items).toHaveLength(200);
    expect(controller.snapshot().open.items.some((item) => item.id === "crow")).toBe(false);
    expect(controller.snapshot().done.items.some((item) => item.id === "crow")).toBe(true);
    controller.dispose();
});

test("a page returning after a toggle cannot restore a stale row", async () => {
    let resolvePage!: (value: { items: ArcTaskSummary[]; nextCursor: string | null }) => void;
    const pending = new Promise<{ items: ArcTaskSummary[]; nextCursor: string | null }>((resolve) => { resolvePage = resolve; });
    const first = row("crow", "ready");
    const source: ArcTodosPageSource = {
        listTodos: async (options) => options?.cursor ? pending : { items: [first], nextCursor: "next" },
        createTodo: async () => { throw new Error("not called"); },
        updateTodo: async (id, patch) => ({ ...row(id, patch.status!), body: "" }),
    };
    const controller = new TodoPageController(source);
    await controller.start();
    const loadMore = controller.open.loadMore();
    await controller.toggle(first, true);
    resolvePage({ items: [first, row("parrot", "ready")], nextCursor: null });
    await loadMore;
    expect(controller.snapshot().open.items.map((item) => item.id)).toEqual(["parrot"]);
    expect(controller.snapshot().done.items.map((item) => item.id)).toEqual(["crow"]);
    controller.dispose();
});

test("live page starts with Done closed and does not fetch while rendering", () => {
    let calls = 0;
    const source: ArcTodosPageSource = {
        listTodos: async () => { calls++; return { items: [], nextCursor: null }; },
        createTodo: async () => { throw new Error("not called"); },
        updateTodo: async () => { throw new Error("not called"); },
    };
    const html = renderToStaticMarkup(createElement(ArcTodosPage, {
        rows: { state: "unknown" }, source, display: defaultArcDisplay("todos"), onDisplayChange: () => {},
    }));
    expect(html).toContain("<summary>Done</summary>");
    expect(html).not.toContain("<details class=\"arc-group\" open");
    expect(calls).toBe(0);
});

test("quick add keeps edits made while a todo is saving", async () => {
    const window = new Window({ url: "https://example.test/" });
    const previous = new Map<string, PropertyDescriptor | undefined>();
    const globals: Record<string, unknown> = {
        window, document: window.document, navigator: window.navigator,
        HTMLElement: window.HTMLElement, Node: window.Node, Event: window.Event,
        IS_REACT_ACT_ENVIRONMENT: true,
    };
    for (const [key, value] of Object.entries(globals)) {
        previous.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
        Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
    }
    let finish!: (value: Task) => void;
    let fail!: (error: Error) => void;
    const calls: string[] = [];
    const source: ArcTodosPageSource = {
        listTodos: async () => ({ items: [], nextCursor: null }),
        createTodo: async ({ title }) => {
            calls.push(title);
            return new Promise<Task>((resolve, reject) => { finish = resolve; fail = reject; });
        },
        updateTodo: async () => { throw new Error("not called"); },
    };
    const container = window.document.createElement("div");
    window.document.body.appendChild(container);
    const { createRoot } = await import("react-dom/client");
    const root = createRoot(container as unknown as HTMLElement);
    try {
        await act(async () => { root.render(createElement(ArcTodosPage, {
            rows: { state: "unknown" }, source, display: defaultArcDisplay("todos"), onDisplayChange: () => {},
        })); });
        const input = container.querySelector('input[aria-label="Add a todo"]') as unknown as HTMLInputElement;
        const edit = async (value: string) => act(async () => {
            Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value")!.set!.call(input, value);
            input.dispatchEvent(new window.Event("input", { bubbles: true }) as unknown as Event);
        });
        await edit("crow");
        await act(async () => { input.closest("form")!.dispatchEvent(new window.Event("submit", { bubbles: true, cancelable: true }) as unknown as Event); });
        expect(window.document.activeElement).toBe(input as unknown as typeof window.document.activeElement);
        expect(input.disabled).toBe(false);
        expect(input.value).toBe("");
        await act(async () => { input.closest("form")!.dispatchEvent(new window.Event("submit", { bubbles: true, cancelable: true }) as unknown as Event); });
        await edit("parrot");
        const summary = container.querySelector("summary")!;
        await act(async () => { summary.focus(); });
        await act(async () => { finish({ ...row("crow", "ready"), body: "" }); });
        expect(calls).toEqual(["crow", "parrot"]);
        expect(input.value).toBe("");
        expect(window.document.activeElement).toBe(summary);
        await edit("ship");
        await act(async () => { input.closest("form")!.dispatchEvent(new window.Event("submit", { bubbles: true, cancelable: true }) as unknown as Event); });
        await act(async () => { input.closest("form")!.dispatchEvent(new window.Event("submit", { bubbles: true, cancelable: true }) as unknown as Event); });
        expect(input.value).toBe("ship");
        expect(container.querySelector('[role="alert"]')).toBeNull();
        await edit("ship revised");
        expect(calls).toEqual(["crow", "parrot"]);
        await act(async () => { finish({ ...row("parrot", "ready"), body: "" }); });
        expect(calls).toEqual(["crow", "parrot", "ship revised"]);
        expect(input.value).toBe("");
        await edit("anchor");
        await act(async () => { input.closest("form")!.dispatchEvent(new window.Event("submit", { bubbles: true, cancelable: true }) as unknown as Event); });
        await act(async () => { fail(Object.assign(new Error("offline"), { code: "unavailable" })); });
        expect(calls).toEqual(["crow", "parrot", "ship revised"]);
        expect(input.value).toBe("anchor");
        expect(container.querySelector('[role="alert"]')?.textContent).toContain("ship revised");
        await act(async () => { input.closest("form")!.dispatchEvent(new window.Event("submit", { bubbles: true, cancelable: true }) as unknown as Event); });
        await act(async () => { fail(Object.assign(new Error("offline"), { code: "unavailable" })); });
        expect(input.value).toBe("anchor");
        await act(async () => { input.closest("form")!.dispatchEvent(new window.Event("submit", { bubbles: true, cancelable: true }) as unknown as Event); });
        await edit("rope");
        await act(async () => { input.closest("form")!.dispatchEvent(new window.Event("submit", { bubbles: true, cancelable: true }) as unknown as Event); });
        await act(async () => { fail(Object.assign(new Error("lost reply"), { outcomeUnknown: true })); });
        expect(input.value).toBe("rope");
        expect(container.querySelector('[role="alert"]')?.textContent).toContain("anchor");
        expect(container.querySelector('[role="alert"]')?.textContent).toContain("may have been added");
        expect(calls).toEqual(["crow", "parrot", "ship revised", "anchor", "anchor"]);
    } finally {
        await act(async () => { root.unmount(); });
        for (const [key, descriptor] of previous) {
            if (descriptor) Object.defineProperty(globalThis, key, descriptor);
            else Reflect.deleteProperty(globalThis, key);
        }
    }
});

test("todo toggle and refresh focus follow the result without stealing focus", async () => {
    const window = new Window({ url: "https://example.test/" });
    const previous = new Map<string, PropertyDescriptor | undefined>();
    const globals = { window, document: window.document, navigator: window.navigator, HTMLElement: window.HTMLElement, Node: window.Node, Event: window.Event, IS_REACT_ACT_ENVIRONMENT: true };
    for (const [key, value] of Object.entries(globals)) {
        previous.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
        Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
    }
    let finish!: (value: Task) => void;
    let fail!: (error: Error) => void;
    const source: ArcTodosPageSource = {
        listTodos: async () => ({ items: [row("crow", "ready"), row("parrot", "ready")], nextCursor: null }),
        createTodo: async () => { throw Object.assign(new Error("lost"), { outcomeUnknown: true }); },
        updateTodo: async () => new Promise<Task>((resolve, reject) => { finish = resolve; fail = reject; }),
    };
    const container = window.document.createElement("div");
    window.document.body.appendChild(container);
    const { createRoot } = await import("react-dom/client");
    const root = createRoot(container as unknown as HTMLElement);
    try {
        await act(async () => { root.render(createElement(ArcTodosPage, { rows: { state: "unknown" }, source, display: defaultArcDisplay("todos"), onDisplayChange: () => {} })); });
        const crow = container.querySelector('input[aria-label="Complete crow"]') as unknown as HTMLInputElement;
        const parrot = container.querySelector('input[aria-label="Complete parrot"]') as unknown as HTMLInputElement;
        crow.focus();
        await act(async () => { crow.click(); });
        await act(async () => { fail(new Error("offline")); });
        expect(container.querySelector('[role="alert"]')?.textContent).toContain("offline");
        expect(window.document.activeElement).toBe(crow as unknown as typeof window.document.activeElement);
        await act(async () => { crow.click(); });
        await act(async () => { parrot.focus(); fail(new Error("offline")); });
        expect(window.document.activeElement).toBe(parrot as unknown as typeof window.document.activeElement);
        crow.focus();
        await act(async () => { crow.click(); });
        await act(async () => { finish({ ...row("crow", "done"), body: "" }); });
        expect(window.document.activeElement).toBe(parrot as unknown as typeof window.document.activeElement);
        parrot.focus();
        await act(async () => { parrot.click(); });
        await act(async () => { finish({ ...row("parrot", "done"), body: "" }); });
        const input = container.querySelector('input[aria-label="Add a todo"]') as unknown as HTMLInputElement;
        expect(window.document.activeElement).toBe(input as unknown as typeof window.document.activeElement);
        await act(async () => {
            Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value")!.set!.call(input, "crow");
            input.dispatchEvent(new window.Event("input", { bubbles: true }) as unknown as Event);
            input.closest("form")!.dispatchEvent(new window.Event("submit", { bubbles: true, cancelable: true }) as unknown as Event);
        });
        const refresh = Array.from(container.querySelectorAll("button")).find((button) => button.textContent?.trim() === "Refresh todos")!;
        refresh.focus();
        await act(async () => { refresh.click(); });
        expect(window.document.activeElement).toBe(input as unknown as typeof window.document.activeElement);
        const previousTodo = container.querySelector('input[aria-label="Complete parrot"]') as unknown as HTMLInputElement;
        previousTodo.focus();
        await act(async () => { previousTodo.click(); });
        await act(async () => { finish({ ...row("parrot", "done"), body: "" }); });
        const reloaded = container.querySelector('input[aria-label="Complete crow"]') as unknown as HTMLInputElement;
        expect(window.document.activeElement).toBe(reloaded as unknown as typeof window.document.activeElement);
        reloaded.focus();
        await act(async () => { reloaded.click(); });
        const summary = container.querySelector("summary")!;
        summary.focus();
        await act(async () => { finish({ ...row("crow", "done"), body: "" }); });
        expect(window.document.activeElement).toBe(summary);
    } finally {
        await act(async () => { root.unmount(); });
        await window.happyDOM.close();
        for (const [key, descriptor] of previous) {
            if (descriptor) Object.defineProperty(globalThis, key, descriptor);
            else Reflect.deleteProperty(globalThis, key);
        }
    }
});

test("todo add allows only one request while it is pending", async () => {
    let finish!: (value: Task) => void;
    let calls = 0;
    const source: ArcTodosPageSource = {
        listTodos: async () => ({ items: [], nextCursor: null }),
        createTodo: async () => {
            calls++;
            return new Promise<Task>((resolve) => { finish = resolve; });
        },
        updateTodo: async () => { throw new Error("not called"); },
    };
    const controller = new TodoPageController(source);
    const pending = controller.add("crow");
    expect(controller.snapshot().saving).toBe(true);
    expect(await controller.add("parrot")).toBe(false);
    expect(calls).toBe(1);
    finish({ ...row("crow", "ready"), body: "" });
    expect(await pending).toBe(true);
    controller.dispose();
});

test("unknown todo outcome blocks adds until a successful refresh", async () => {
    let failRefresh = true;
    let calls = 0;
    const source: ArcTodosPageSource = {
        listTodos: async () => {
            if (failRefresh) throw new Error("offline");
            return { items: [row("crow", "ready")], nextCursor: null };
        },
        createTodo: async () => {
            calls++;
            throw Object.assign(new Error("lost reply"), { code: "transport", outcomeUnknown: true });
        },
        updateTodo: async () => { throw new Error("not called"); },
    };
    const controller = new TodoPageController(source);
    expect(await controller.add("crow")).toBe(false);
    expect(controller.snapshot().error).toContain("may have been added");
    controller.clearAddError();
    expect(controller.snapshot().uncertain).toBe(true);
    expect(await controller.add("parrot")).toBe(false);
    await controller.refreshAfterUnknown();
    expect(controller.snapshot().uncertain).toBe(true);
    expect(controller.snapshot().feedback).toContain("Could not refresh");
    failRefresh = false;
    await controller.refreshAfterUnknown();
    expect(controller.snapshot().uncertain).toBe(false);
    expect(controller.snapshot().feedback).toContain("refreshed");
    expect(controller.snapshot().open.items[0]?.title).toBe("crow");
    await controller.add("parrot");
    expect(calls).toBe(2);
    controller.dispose();
});

test("editing clears a definite todo validation error", async () => {
    const source: ArcTodosPageSource = {
        listTodos: async () => ({ items: [], nextCursor: null }),
        createTodo: async () => { throw Object.assign(new Error("Title too long"), { code: "invalid_request" }); },
        updateTodo: async () => { throw new Error("not called"); },
    };
    const controller = new TodoPageController(source);
    await controller.add("x".repeat(501));
    expect(controller.snapshot().error).toContain("Title too long");
    controller.clearAddError();
    expect(controller.snapshot().error).toBeNull();
    controller.dispose();
});
