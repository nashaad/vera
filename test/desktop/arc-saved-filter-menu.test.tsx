import { expect, test } from "bun:test";
import { Window } from "happy-dom";
import { act, useState } from "react";
import { ArcTaskFilterSaveForm } from "../../clients/ui/src/pages/arc/TaskFilters.tsx";
import { defaultArcDisplay } from "../../clients/ui/src/pages/arc/helpers.ts";

import type { SavedFilter } from "../../packages/arc/src/types.ts";
import { notifySavedFilters, type ArcSavedFilterSource } from "../../clients/ui/src/pages/arc/saved-filters.ts";
import { SavedFilterNav } from "../../clients/ui/src/workbench/SavedFilterNav.tsx";
import { ArcTasksPage } from "../../clients/ui/src/pages/arc/TasksPage.tsx";
import { ArcShellPage } from "../../clients/ui/src/pages/arc/ArcShellPage.tsx";
import { ArcSourcesProvider } from "../../clients/ui/src/pages/arc/sources.tsx";
import type { Route } from "../../clients/ui/src/pages/routes.ts";

const filter: SavedFilter = { id: 1, name: "Crow charts", filter: {}, view: { layout: "list", groupBy: null, order: "priority", properties: [] }, createdAt: "", updatedAt: "" };
const source: ArcSavedFilterSource = {
    listSavedFilters: async () => ({ items: [filter], nextCursor: null }),
    getSavedFilter: async () => filter,
    createSavedFilter: async () => filter,
    deleteSavedFilter: async () => {},
};

test("filter dialogs restore focus and saved rows receive async focus", async () => {
    const window = new Window({ url: "https://example.test" });
    const previous = new Map<string, PropertyDescriptor | undefined>();
    const globals = { window, document: window.document, navigator: window.navigator, HTMLElement: window.HTMLElement, Node: window.Node, Event: window.Event, CustomEvent: window.CustomEvent, KeyboardEvent: window.KeyboardEvent, getComputedStyle: window.getComputedStyle.bind(window), IS_REACT_ACT_ENVIRONMENT: true };
    for (const [key, value] of Object.entries(globals)) {
        previous.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
        Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
    }
    const container = window.document.createElement("div");
    window.document.body.appendChild(container);
    const { createRoot } = await import("react-dom/client");
    const root = createRoot(container as unknown as HTMLElement);
    let resolveList: ((page: { items: SavedFilter[]; nextCursor: string | null }) => void) | undefined;
    let resolveSave: (() => void) | undefined;
    let listDeferred = false;
    const testSource: ArcSavedFilterSource = { ...source, listSavedFilters: async () => listDeferred
        ? new Promise((resolve) => { resolveList = resolve; })
        : { items: [], nextCursor: "next" } };
    const button = (label: string) => Array.from(container.querySelectorAll("button")).find((item) => item.textContent?.trim() === label)!;
    try {
        await act(async () => root.render(<><SavedFilterNav source={testSource} route={{ kind: "arcTasks" }} navigate={() => {}} /><ArcTasksPage
            rows={{ state: "unknown" }} display={defaultArcDisplay("tasks")} onDisplayChange={() => {}} onOpenTask={() => {}}
            createSource={{ createTask: async () => ({ ok: false, code: "unavailable", message: "Unavailable" }), listProjects: async () => ({ ok: true, result: { items: [], nextCursor: null } }) }}
            onRefreshTasks={() => {}}
            onSaveFilter={async () => {
                await new Promise<void>((resolve) => { resolveSave = resolve; });
                window.document.dispatchEvent(new window.CustomEvent("arc-saved-filter-created", { detail: { source: testSource, savedFilter: filter } }));
                notifySavedFilters(testSource);
            }}
        /><button>Elsewhere</button></>));
        const newTask = button("New task");
        await act(async () => newTask.click());
        const taskForm = container.querySelector('form[aria-label="New task"]')!;
        const cancelTask = Array.from(taskForm.querySelectorAll("button")).find((item) => item.textContent?.trim() === "Cancel")!;
        cancelTask.focus();
        await act(async () => cancelTask.click());
        expect(window.document.activeElement).toBe(newTask);
        const more = button("More");
        more.focus();
        await act(async () => more.click());
        const dialog = container.querySelector('[role="dialog"]')!;
        expect(window.document.activeElement).toBe(dialog);
        await act(async () => dialog.dispatchEvent(new window.KeyboardEvent("keydown", { key: "Escape", bubbles: true })));
        expect(container.querySelector('[role="dialog"]')).toBeNull();
        expect(window.document.activeElement).toBe(more);
        await act(async () => more.click());
        const last = button("Next page");
        last.focus();
        const tab = new window.KeyboardEvent("keydown", { key: "Tab", bubbles: true, cancelable: true });
        await act(async () => {
            last.dispatchEvent(tab);
            expect(tab.defaultPrevented).toBe(false);
            expect(container.querySelector('[role="dialog"]')).not.toBeNull();
            button("Display").focus();
            await new Promise((resolve) => setTimeout(resolve, 0));
        });
        expect(container.querySelector('[role="dialog"]')).toBeNull();
        expect(window.document.activeElement).toBe(button("Display"));
        const save = button("Save");
        await act(async () => save.click());
        const input = container.querySelector('input[aria-label="Filter name"]')!;
        expect(window.document.activeElement).toBe(input);
        await act(async () => input.dispatchEvent(new window.KeyboardEvent("keydown", { key: "Escape", bubbles: true })));
        expect(window.document.activeElement).toBe(save);
        await act(async () => save.click());
        const name = container.querySelector('input[aria-label="Filter name"]')!;
        await act(async () => {
            Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value")!.set!.call(name, "Crow charts");
            name.dispatchEvent(new window.Event("input", { bubbles: true }));
            name.closest("form")!.dispatchEvent(new window.Event("submit", { bubbles: true, cancelable: true }));
        });
        listDeferred = true;
        await act(async () => { resolveSave!(); });
        const row = button("Crow charts");
        expect(window.document.activeElement).toBe(row);
        await act(async () => { resolveList!({ items: [], nextCursor: "next" }); });
        expect(button("Crow charts")).toBe(row);
        expect(window.document.activeElement).toBe(row);
        await act(async () => { notifySavedFilters(testSource); });
        await act(async () => { resolveList!({ items: [filter], nextCursor: null }); });
        expect(window.document.activeElement).toBe(button("Crow charts"));
        await act(async () => { notifySavedFilters(testSource); });
        await act(async () => { resolveList!({ items: [], nextCursor: null }); });
        expect(Array.from(container.querySelectorAll("button")).some((item) => item.textContent?.trim() === "Crow charts")).toBe(false);
        await act(async () => save.click());
        const nextName = container.querySelector('input[aria-label="Filter name"]')!;
        await act(async () => {
            Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value")!.set!.call(nextName, "Crow maps");
            nextName.dispatchEvent(new window.Event("input", { bubbles: true }));
            nextName.closest("form")!.dispatchEvent(new window.Event("submit", { bubbles: true, cancelable: true }));
        });
        button("Elsewhere").focus();
        await act(async () => { resolveSave!(); });
        expect(window.document.activeElement).toBe(button("Elsewhere"));
    } finally {
        await act(async () => root.unmount());
        await window.happyDOM.close();
        for (const [key, descriptor] of previous) {
            if (descriptor) Object.defineProperty(globalThis, key, descriptor);
            else Reflect.deleteProperty(globalThis, key);
        }
    }
});

test("More follows focus in both directions and keeps portal menus usable", async () => {
    const window = new Window({ url: "https://example.test" });
    const previous = new Map<string, PropertyDescriptor | undefined>();
    const globals = { window, document: window.document, navigator: window.navigator, HTMLElement: window.HTMLElement, Node: window.Node, Event: window.Event, MouseEvent: window.MouseEvent, KeyboardEvent: window.KeyboardEvent, getComputedStyle: window.getComputedStyle.bind(window), IS_REACT_ACT_ENVIRONMENT: true };
    for (const [key, value] of Object.entries(globals)) {
        previous.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
        Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
    }
    const container = window.document.createElement("div");
    window.document.body.appendChild(container);
    const { createRoot } = await import("react-dom/client");
    const root = createRoot(container as unknown as HTMLElement);
    let deleted: number | undefined;
    const testSource: ArcSavedFilterSource = {
        ...source,
        listSavedFilters: async ({ cursor }) => cursor ? { items: [filter], nextCursor: "next-page" } : { items: [], nextCursor: "more" },
        deleteSavedFilter: async (id) => { deleted = id; },
    };
    const button = (label: string) => Array.from(container.querySelectorAll("button")).find((item) => item.textContent?.trim() === label)!;
    try {
        await act(async () => { root.render(<><button>Before</button><SavedFilterNav source={testSource} route={{ kind: "arcTasks" }} navigate={() => {}} /><div hidden><button>Hidden</button></div><div style={{ display: "none" }}><button>Not rendered</button></div><button>After</button></>); });
        let more = button("More");
        await act(async () => { more.click(); });
        const dialog = container.querySelector('[role="dialog"]') as HTMLElement;
        const close = button("Close");
        const row = button("Crow charts");
        const trigger = container.querySelector('button[aria-label="Options for Crow charts"]') as HTMLButtonElement;
        expect(window.document.activeElement).toBe(dialog);
        await act(async () => { close.focus(); });
        await act(async () => {
            close.dispatchEvent(new window.FocusEvent("focusout", { bubbles: true, relatedTarget: row }));
            await Promise.resolve();
            row.focus();
            await new Promise((resolve) => setTimeout(resolve, 0));
        });
        expect(container.querySelector('[role="dialog"]')).toBe(dialog);
        await act(async () => { trigger.focus(); });
        await act(async () => { trigger.click(); await new Promise((resolve) => setTimeout(resolve, 0)); });
        const menu = window.document.querySelector('[role="menu"]') as HTMLElement;
        expect(menu).not.toBeNull();
        expect(dialog.contains(menu)).toBe(false);
        expect(window.document.activeElement).toBe(menu);
        expect(container.querySelector('[role="dialog"]')).toBe(dialog);
        await act(async () => { menu.dispatchEvent(new window.KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true })); });
        expect(window.document.activeElement).toBe(trigger);
        expect(container.querySelector('[role="dialog"]')).toBe(dialog);
        await act(async () => { trigger.click(); });
        await act(async () => { (window.document.querySelector('[role="menuitem"]') as HTMLElement).click(); });
        expect(deleted).toBe(filter.id);
        more = button("More");
        await act(async () => { more.click(); });
        const next = button("Next page");
        await act(async () => { next.focus(); });
        const forward = new window.KeyboardEvent("keydown", { key: "Tab", bubbles: true, cancelable: true });
        await act(async () => {
            next.dispatchEvent(forward);
            expect(forward.defaultPrevented).toBe(false);
            expect(container.querySelector('[role="dialog"]')).not.toBeNull();
            button("After").focus();
            await new Promise((resolve) => setTimeout(resolve, 0));
        });
        expect(window.document.activeElement).toBe(button("After"));
        expect(container.querySelector('[role="dialog"]')).toBeNull();
        await act(async () => { more.click(); });
        const first = button("Close");
        await act(async () => { first.focus(); });
        const backward = new window.KeyboardEvent("keydown", { key: "Tab", shiftKey: true, bubbles: true, cancelable: true });
        await act(async () => {
            first.dispatchEvent(backward);
            expect(backward.defaultPrevented).toBe(false);
            expect(container.querySelector('[role="dialog"]')).not.toBeNull();
            more.focus();
            await new Promise((resolve) => setTimeout(resolve, 0));
        });
        expect(window.document.activeElement).toBe(more);
        expect(container.querySelector('[role="dialog"]')).toBeNull();
    } finally {
        await act(async () => { root.unmount(); });
        await window.happyDOM.close();
        for (const [key, descriptor] of previous) {
            if (descriptor) Object.defineProperty(globalThis, key, descriptor);
            else Reflect.deleteProperty(globalThis, key);
        }
    }
});

test("saved filter menu moves and restores focus and dismisses outside", async () => {
    const window = new Window({ url: "https://example.test" });
    const previous = new Map<string, PropertyDescriptor | undefined>();
    const globals = { window, document: window.document, navigator: window.navigator, HTMLElement: window.HTMLElement, Node: window.Node, Event: window.Event, MouseEvent: window.MouseEvent, KeyboardEvent: window.KeyboardEvent, getComputedStyle: window.getComputedStyle.bind(window), IS_REACT_ACT_ENVIRONMENT: true };
    for (const [key, value] of Object.entries(globals)) {
        previous.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
        Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
    }
    const container = window.document.createElement("div");
    window.document.body.appendChild(container);
    const { createRoot } = await import("react-dom/client");
    const root = createRoot(container as unknown as HTMLElement);
    let deleted: number | undefined;
    const routes: unknown[] = [];
    const testSource: ArcSavedFilterSource = { ...source, deleteSavedFilter: async (id) => { deleted = id; } };
    try {
        await act(async () => { root.render(<SavedFilterNav source={testSource} route={{ kind: "arcTasks", savedFilterId: filter.id }} navigate={(route) => { routes.push(route); }} />); });
        const trigger = container.querySelector('button[aria-label="Options for Crow charts"]') as HTMLButtonElement;
        await act(async () => { trigger.click(); });
        const menu = window.document.querySelector('[role="menu"]') as HTMLElement;
        const item = menu.querySelector('[role="menuitem"]') as HTMLElement;
        expect(menu.className).toBe("menu");
        expect(item.textContent).toBe("Delete");
        expect(window.document.activeElement).toBe(menu);
        expect(item.dataset.focused).toBe("true");
        await act(async () => { menu.dispatchEvent(new window.KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true })); });
        expect(item.dataset.focused).toBe("true");
        await act(async () => { menu.dispatchEvent(new window.KeyboardEvent("keydown", { key: "Escape", bubbles: true })); });
        expect(window.document.querySelector('[role="menu"]')).toBeNull();
        expect(window.document.activeElement).toBe(trigger);
        await act(async () => { trigger.click(); });
        await act(async () => { window.document.body.dispatchEvent(new window.PointerEvent("pointerdown", { bubbles: true })); });
        expect(window.document.querySelector('[role="menu"]')).toBeNull();
        await act(async () => { trigger.click(); });
        await act(async () => { trigger.dispatchEvent(new window.PointerEvent("pointerdown", { bubbles: true })); });
        await act(async () => { trigger.dispatchEvent(new window.MouseEvent("click", { bubbles: true, detail: 1 })); });
        expect(window.document.querySelector('[role="menu"]')).toBeNull();
        await act(async () => { trigger.click(); });
        await act(async () => { (window.document.querySelector('[role="menuitem"]') as HTMLElement).click(); });
        expect(deleted).toBe(filter.id);
        expect(routes).toEqual([{ kind: "arcTasks" }]);
        expect(window.document.querySelector('[role="menu"]')).toBeNull();
    } finally {
        await act(async () => { root.unmount(); });
        await window.happyDOM.close();
        for (const [key, descriptor] of previous) {
            if (descriptor) Object.defineProperty(globalThis, key, descriptor);
            else Reflect.deleteProperty(globalThis, key);
        }
    }
});

test("save form keeps its name and error until a successful save", async () => {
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
    const calls: unknown[][] = [];
    let reject = true;
    let finished = 0;
    function Probe() {
        const [name, setName] = useState("");
        return <ArcTaskFilterSaveForm name={name} filter={{ q: "treasure" }} display={defaultArcDisplay("tasks")}
            onNameChange={setName} onCancel={() => {}} onUnavailable={() => {}} onSaved={() => { finished++; }}
            onSave={async (...args) => { calls.push(args); if (reject) throw new Error("Name exceeds 256 bytes"); }} />;
    }
    try {
        await act(async () => { root.render(<Probe />); });
        const form = container.querySelector("form")!;
        const input = container.querySelector("input")!;
        const submit = async () => { await act(async () => { form.dispatchEvent(new window.Event("submit", { bubbles: true, cancelable: true })); }); };
        await submit();
        expect(container.textContent).toContain("A filter name is required.");
        await act(async () => {
            const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value")!.set!;
            setter.call(input, "C".repeat(257));
            input.dispatchEvent(new window.Event("input", { bubbles: true }));
        });
        await submit();
        expect(input.value).toBe("C".repeat(257));
        expect(container.textContent).toContain("Name exceeds 256 bytes");
        expect(window.document.activeElement).toBe(input);
        expect(finished).toBe(0);
        expect(calls[0]![0]).toBe("C".repeat(257));
        expect(calls[0]![1]).toEqual({ q: "treasure" });
        reject = false;
        await submit();
        expect(finished).toBe(1);
    } finally {
        await act(async () => { root.unmount(); });
        await window.happyDOM.close();
        for (const [key, descriptor] of previous) {
            if (descriptor) Object.defineProperty(globalThis, key, descriptor);
            else Reflect.deleteProperty(globalThis, key);
        }
    }
});

for (const focus of ["inside", "body"] as const) {
    test(`More saved filters stays open after blur with focus on ${focus}`, async () => {
        const window = new Window();
        const previous = { window: globalThis.window, document: globalThis.document, HTMLElement: globalThis.HTMLElement, Node: globalThis.Node, act: globalThis.IS_REACT_ACT_ENVIRONMENT };
        Object.assign(globalThis, { window, document: window.document, HTMLElement: window.HTMLElement, Node: window.Node, IS_REACT_ACT_ENVIRONMENT: true });
        const container = window.document.createElement("div");
        window.document.body.append(container);
        const { createRoot } = await import("react-dom/client");
        const root = createRoot(container as unknown as HTMLElement);
        const filteredSource: ArcSavedFilterSource = {
            ...source,
            listSavedFilters: async (query) => query?.cursor
                ? { items: [filter], nextCursor: null }
                : { items: [], nextCursor: "page-2" },
        };
        const button = (name: string) => [...container.querySelectorAll("button")].find((item) => item.textContent?.trim() === name) as unknown as HTMLButtonElement;
        try {
            await act(async () => { root.render(<SavedFilterNav source={filteredSource} route={{ kind: "arcTasks" }} navigate={() => {}} />); });
            await act(async () => { button("More").click(); });
            const dialog = container.querySelector('[role="dialog"]');
            const close = button("Close");
            await act(async () => {
                close.focus();
                if (focus === "inside") {
                    close.dispatchEvent(new window.FocusEvent("focusout", { bubbles: true }));
                } else {
                    close.blur();
                }
                await new Promise((resolve) => setTimeout(resolve, 0));
            });
            expect(window.document.activeElement).toBe(focus === "inside" ? close : window.document.body);
            expect(container.querySelector('[role="dialog"]')).toBe(dialog);
        } finally {
            await act(async () => { root.unmount(); });
            window.happyDOM.close();
            Object.assign(globalThis, { window: previous.window, document: previous.document, HTMLElement: previous.HTMLElement, Node: previous.Node, IS_REACT_ACT_ENVIRONMENT: previous.act });
        }
    });
}

test("opening an externally deleted filter removes its sidebar row", async () => {
    for (const retained of [false, true]) {
        const window = new Window({ url: "https://example.test" });
        const previous = new Map<string, PropertyDescriptor | undefined>();
        const globals = { window, document: window.document, navigator: window.navigator, HTMLElement: window.HTMLElement, Node: window.Node, Event: window.Event, CustomEvent: window.CustomEvent, IS_REACT_ACT_ENVIRONMENT: true };
        for (const [key, value] of Object.entries(globals)) {
            previous.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
            Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
        }
        const container = window.document.createElement("div");
        window.document.body.appendChild(container);
        const { createRoot } = await import("react-dom/client");
        const root = createRoot(container as unknown as HTMLElement);
        let exists = true;
        const testSource: ArcSavedFilterSource = {
            ...source,
            listSavedFilters: async () => ({ items: exists && !retained ? [filter] : [], nextCursor: null }),
            getSavedFilter: async () => exists ? filter : null,
        };
        function Fixture() {
            const [route, setRoute] = useState<Route>({ kind: "arcTasks" });
            return <ArcSourcesProvider sources={{ savedFilters: testSource }}>
                <SavedFilterNav source={testSource} route={route} navigate={setRoute} />
                <ArcShellPage route={route} onOpenTask={() => {}} />
            </ArcSourcesProvider>;
        }
        try {
            await act(async () => { root.render(<Fixture />); });
            if (retained) {
                await act(async () => {
                    window.document.dispatchEvent(new window.CustomEvent("arc-saved-filter-created", { detail: { source: testSource, savedFilter: filter } }));
                });
            }
            const row = Array.from(container.querySelectorAll("button")).find((item) => item.textContent?.trim() === filter.name)!;
            expect(row).toBeDefined();
            exists = false;
            await act(async () => { row.click(); });
            expect(container.querySelector('[role="alert"]')?.textContent).toContain("Saved filter not found.");
            expect(Array.from(container.querySelectorAll("button")).some((item) => item.textContent?.trim() === filter.name)).toBe(false);
        } finally {
            await act(async () => { root.unmount(); });
            await window.happyDOM.close();
            for (const [key, descriptor] of previous) {
                if (descriptor) Object.defineProperty(globalThis, key, descriptor);
                else Reflect.deleteProperty(globalThis, key);
            }
        }
    }
});
