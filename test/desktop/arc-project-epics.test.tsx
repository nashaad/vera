import { expect, test } from "bun:test";
import { Window } from "happy-dom";
import { act } from "react";
import { renderToStaticMarkup } from "react-dom/server";

import { ArcDesktopProvider } from "../../clients/ui/src/pages/arc/ArcDesktop.tsx";
import { ProjectEpics, type ProjectEpicsSource } from "../../clients/ui/src/pages/arc/ProjectEpics.tsx";
import { ArcProjectsPage } from "../../clients/ui/src/pages/arc/ProjectsPage.tsx";
import { ArcBoardController } from "../../clients/ui/src/pages/arc/board-controller.ts";
import { ArcRequestBudget } from "../../clients/ui/src/pages/arc/request-budget.ts";
import type { ArcProjectCard } from "../../clients/ui/src/pages/arc/types.ts";
import { defaultArcDisplay } from "../../clients/ui/src/pages/arc/helpers.ts";
import { editorGlobals } from "./editor-dom.ts";
import type { Epic } from "../../packages/arc/src/types.ts";

const epic: Epic = { key: 2, project: 1, projectName: "General", place: "ship", name: "Voyage", brief: "", status: "planned", targetDate: null, createdAt: "2026-01-01", updatedAt: "2026-01-01", archivedAt: null };

for (const action of ["Rename", "Complete", "Archive"] as const) {
    test(`unknown epic ${action} requires an individual refresh`, async () => {
        const window = new Window({ url: "https://example.test" });
        const previous = new Map<string, PropertyDescriptor | undefined>();
        for (const [key, value] of Object.entries({ window, document: window.document, navigator: window.navigator, HTMLElement: window.HTMLElement, Node: window.Node, Event: window.Event, MouseEvent: window.MouseEvent, IS_REACT_ACT_ENVIRONMENT: true })) {
            previous.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
            Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
        }
        let reads = 0;
        let writes = 0;
        let missing = false;
        const source: ProjectEpicsSource = {
            listEpics: async () => ({ items: missing ? [] : [epic], nextCursor: null }),
            getEpic: async () => { reads++; return epic; },
            epicProgress: async () => [],
            createEpic: async () => epic,
            updateEpic: async () => { writes++; throw new Error("disconnected"); },
            unarchiveEpic: async () => epic,
            archiveEpic: async () => { writes++; throw new Error("disconnected"); },
        };
        const container = window.document.createElement("div");
        window.document.body.appendChild(container);
        const { createRoot } = await import("react-dom/client");
        const root = createRoot(container as unknown as HTMLElement);
        const button = (label: string) => [...container.querySelectorAll("button")].find((item) => item.textContent === label)!;
        const click = async (label: string) => { await act(async () => { button(label).focus(); button(label).click(); }); };
        try {
            await act(async () => { root.render(<ArcDesktopProvider><ProjectEpics project="1" projectName="General" source={source} /></ArcDesktopProvider>); });
            await click("Epics");
            await click(action);
            if (action === "Rename") {
                const input = container.querySelector("input")!;
                await act(async () => {
                    Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value")!.set!.call(input, "Crow voyage");
                    input.dispatchEvent(new window.Event("input", { bubbles: true }));
                    input.focus();
                    input.closest("form")!.dispatchEvent(new window.Event("submit", { bubbles: true, cancelable: true }));
                });
            } else await click("Confirm");
            expect(writes).toBe(1);
            expect(container.textContent).toContain("outcome is unknown");
            if (action === "Rename") expect(container.querySelector("input")?.value).toBe("Crow voyage");
            if (action === "Rename") missing = true;
            await click("Refresh");
            expect(reads).toBe(1);
            expect(window.document.activeElement).not.toBe(window.document.body);
            if (action === "Rename") expect(container.querySelector("input")?.value).toBe("Crow voyage");
        } finally {
            await act(async () => { root.unmount(); });
            await window.happyDOM.close();
            for (const [key, descriptor] of previous) {
                if (descriptor) Object.defineProperty(globalThis, key, descriptor);
                else Reflect.deleteProperty(globalThis, key);
            }
        }
    });
}

test("failed or pending epic lookup keeps writes blocked and respects moved focus", async () => {
    const window = new Window({ url: "https://example.test" });
    const previous = new Map<string, PropertyDescriptor | undefined>();
    for (const [key, value] of Object.entries({ window, document: window.document, navigator: window.navigator, HTMLElement: window.HTMLElement, Node: window.Node, Event: window.Event, MouseEvent: window.MouseEvent, IS_REACT_ACT_ENVIRONMENT: true })) {
        previous.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
        Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
    }
    let fail = true;
    let release!: (value: Epic) => void;
    const source: ProjectEpicsSource = {
        listEpics: async () => ({ items: [epic], nextCursor: null }),
        getEpic: async () => {
            if (fail) throw new Error("Lookup failed");
            return new Promise((resolve) => { release = resolve; });
        },
        epicProgress: async () => [],
        createEpic: async () => epic,
        updateEpic: async () => { throw new Error("disconnected"); },
        unarchiveEpic: async () => epic,
        archiveEpic: async () => epic,
    };
    const container = window.document.createElement("div");
    const outside = window.document.createElement("button");
    window.document.body.append(container, outside);
    const { createRoot } = await import("react-dom/client");
    const root = createRoot(container as unknown as HTMLElement);
    const button = (label: string) => [...container.querySelectorAll("button")].find((item) => item.textContent === label)!;
    try {
        await act(async () => { root.render(<ArcDesktopProvider><ProjectEpics project="1" projectName="General" source={source} /></ArcDesktopProvider>); });
        await act(async () => { button("Epics").click(); });
        await act(async () => { button("Complete").click(); });
        await act(async () => { button("Confirm").click(); });
        await act(async () => { button("Refresh").click(); });
        expect(container.textContent).toContain("outcome is unknown");
        expect(container.textContent).toContain("Lookup failed");
        expect(button("Confirm").disabled).toBe(true);
        fail = false;
        await act(async () => { button("Refresh").focus(); button("Refresh").click(); });
        expect(button("Confirm").disabled).toBe(true);
        await act(async () => { outside.focus(); });
        await act(async () => { release(epic); });
        expect(window.document.activeElement === outside).toBe(true);
        expect(button("Confirm").disabled).toBe(false);
    } finally {
        await act(async () => { root.unmount(); });
        await window.happyDOM.close();
        for (const [key, descriptor] of previous) {
            if (descriptor) Object.defineProperty(globalThis, key, descriptor);
            else Reflect.deleteProperty(globalThis, key);
        }
    }
});

for (const result of ["missing", "error", "archived"] as const) {
    test(`unknown epic rename shows ${result} lookup recovery`, async () => {
        const window = new Window({ url: "https://example.test" });
        const previous = new Map<string, PropertyDescriptor | undefined>();
        for (const [key, value] of Object.entries({ window, document: window.document, navigator: window.navigator, HTMLElement: window.HTMLElement, Node: window.Node, Event: window.Event, MouseEvent: window.MouseEvent, IS_REACT_ACT_ENVIRONMENT: true })) {
            previous.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
            Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
        }
        let refreshed = false;
        const source: ProjectEpicsSource = {
            listEpics: async () => ({ items: refreshed ? [] : [epic], nextCursor: null }),
            getEpic: async () => {
                if (result === "error") throw new Error("Connection lost");
                if (result === "missing") return null;
                return { ...epic, name: "Current voyage", status: "completed", archivedAt: "2026-01-02" };
            },
            epicProgress: async () => [],
            createEpic: async () => epic,
            updateEpic: async () => { throw new Error("disconnected"); },
            unarchiveEpic: async () => epic,
            archiveEpic: async () => epic,
        };
        const container = window.document.createElement("div");
        window.document.body.appendChild(container);
        const { createRoot } = await import("react-dom/client");
        const root = createRoot(container as unknown as HTMLElement);
        const button = (label: string) => [...container.querySelectorAll("button")].find((item) => item.textContent === label)!;
        try {
            await act(async () => { root.render(<ArcDesktopProvider><ProjectEpics project="1" projectName="General" source={source} /></ArcDesktopProvider>); });
            await act(async () => { button("Epics").click(); });
            await act(async () => { button("Rename").click(); });
            const input = container.querySelector("input")!;
            await act(async () => {
                Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value")!.set!.call(input, "My draft");
                input.dispatchEvent(new window.Event("input", { bubbles: true }));
                input.closest("form")!.dispatchEvent(new window.Event("submit", { bubbles: true, cancelable: true }));
            });
            refreshed = true;
            await act(async () => { button("Refresh").focus(); button("Refresh").click(); });
            expect(container.querySelector("input")?.value).toBe("My draft");
            expect(window.document.activeElement === container.querySelector("input")).toBe(true);
            if (result === "archived") {
                expect(container.textContent).toContain("Current voyage");
                expect(container.textContent).toContain("Completed");
                expect(container.textContent).toContain("Archived");
            } else {
                expect(container.textContent).toContain("Could not reload epic");
                if (result === "error") expect(container.textContent).toContain("Connection lost");
                expect(button("Save name").disabled).toBe(true);
                expect(button("Refresh").disabled).toBe(false);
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
}

test("unknown epic refresh respects focus moved during page reload", async () => {
    const window = new Window({ url: "https://example.test" });
    const previous = new Map<string, PropertyDescriptor | undefined>();
    for (const [key, value] of Object.entries({ window, document: window.document, navigator: window.navigator, HTMLElement: window.HTMLElement, Node: window.Node, Event: window.Event, MouseEvent: window.MouseEvent, IS_REACT_ACT_ENVIRONMENT: true })) {
        previous.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
        Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
    }
    let defer = false;
    let release!: (value: { items: Epic[]; nextCursor: null }) => void;
    const source: ProjectEpicsSource = {
        listEpics: async () => defer ? new Promise((resolve) => { release = resolve; }) : { items: [epic], nextCursor: null },
        getEpic: async () => epic,
        epicProgress: async () => [],
        createEpic: async () => epic,
        updateEpic: async () => { throw new Error("disconnected"); },
        unarchiveEpic: async () => epic,
        archiveEpic: async () => epic,
    };
    const container = window.document.createElement("div");
    const outside = window.document.createElement("button");
    window.document.body.append(container, outside);
    const { createRoot } = await import("react-dom/client");
    const root = createRoot(container as unknown as HTMLElement);
    const button = (label: string) => [...container.querySelectorAll("button")].find((item) => item.textContent === label)!;
    try {
        await act(async () => { root.render(<ArcDesktopProvider><ProjectEpics project="1" projectName="General" source={source} /></ArcDesktopProvider>); });
        await act(async () => { button("Epics").click(); });
        await act(async () => { button("Complete").click(); });
        await act(async () => { button("Confirm").click(); });
        defer = true;
        await act(async () => { button("Refresh").focus(); button("Refresh").click(); });
        expect(button("Confirm").disabled).toBe(true);
        await act(async () => { outside.focus(); });
        await act(async () => { release({ items: [epic], nextCursor: null }); });
        expect(window.document.activeElement === outside).toBe(true);
    } finally {
        await act(async () => { root.unmount(); });
        await window.happyDOM.close();
        for (const [key, descriptor] of previous) {
            if (descriptor) Object.defineProperty(globalThis, key, descriptor);
            else Reflect.deleteProperty(globalThis, key);
        }
    }
});

test("project epics page requests, progress and mutations", async () => {
    const calls: unknown[] = [];
    const signals: AbortSignal[] = [];
    let failCreate = false;
    let paged = false;
    let archived = false;
    const source: ProjectEpicsSource = {
        getEpic: async () => epic,
        listEpics: async (options, signal) => { calls.push(options); if (signal) signals.push(signal); return { items: archived ? [] : [epic], nextCursor: paged && options.cursor !== "22" ? options.cursor ? String(Number(options.cursor) + 1) : "1" : null }; },
        epicProgress: async (refs, signal) => { calls.push(refs); if (signal) signals.push(signal); return [{ epic: 2, total: 4, done: 2, open: 2, blocked: 0, percentDone: 50 }]; },
        createEpic: async (input) => { calls.push(input); if (failCreate) throw new Error("disconnected"); return epic; },
        updateEpic: async (ref, patch) => { calls.push([ref, patch]); return epic; },
        unarchiveEpic: async () => epic,
        archiveEpic: async (ref) => { calls.push(["archive", ref]); archived = true; return epic; },
    };
    const window = new Window({ url: "https://example.test" });
    const previous = new Map<string, PropertyDescriptor | undefined>();
    for (const [key, value] of Object.entries({ ...editorGlobals(window), window, document: window.document, navigator: window.navigator, HTMLElement: window.HTMLElement, Node: window.Node, Event: window.Event, MouseEvent: window.MouseEvent, IS_REACT_ACT_ENVIRONMENT: true })) {
        previous.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
        Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
    }
    const container = window.document.createElement("div");
    window.document.body.appendChild(container);
    const { createRoot } = await import("react-dom/client");
    const root = createRoot(container as unknown as HTMLElement);
    const click = async (label: string) => {
        const button = [...container.querySelectorAll("button")].find((item) => item.textContent === label);
        expect(button).toBeDefined();
        await act(async () => { button!.click(); });
    };
    try {
        await act(async () => { root.render(<ArcDesktopProvider><ProjectEpics project="1" projectName="General" source={source} /></ArcDesktopProvider>); });
        expect(container.querySelector(".arc-epic-disclosure .arc-epic-chevron")).not.toBeNull();
        expect(calls).toEqual([]);
        await click("Epics");
        expect(calls[0]).toEqual({ project: 1, cursor: null, limit: 25 });
        expect(container.textContent).toContain("2/4 (50%)");
        expect(container.textContent).toContain("2 open");
        expect(container.textContent).toContain("0 blocked");
        expect(container.querySelector(".arc-board-pagination")).toBeNull();
        let row = container.querySelector('[data-arc-epic="2"]')!;
        expect(row.querySelector("strong")).toBeNull();
        expect(row.querySelector("progress")?.parentElement?.className).toBe("arc-progress");
        expect(row.querySelector("progress")?.className).toBe("arc-progress-track");
        expect(row.querySelectorAll(".arc-create-actions")).toHaveLength(2);
        paged = true;
        await click("Epics");
        await click("Epics");
        expect(container.querySelector(".arc-board-pagination")).not.toBeNull();
        await click("Next");
        expect(calls).toContainEqual({ project: 1, cursor: "1", limit: 25 });
        expect(signals[0]).toBe(signals[1]);
        for (let index = 0; index < 21; index++) await click("Next");
        expect(calls).toContainEqual({ project: 1, cursor: "22", limit: 25 });
        expect((container.querySelector(".arc-board-pagination button:first-child") as HTMLButtonElement).disabled).toBe(false);
        expect((container.querySelector(".arc-board-pagination button:last-child") as HTMLButtonElement).disabled).toBe(true);
        await click("Back");
        await click("Rename");
        await click("Next");
        expect(container.querySelector('[data-arc-epic="2"] form')).not.toBeNull();
        await click("Back");
        row = container.querySelector('[data-arc-epic="2"]')!;
        const rename = [...row.querySelectorAll("button")].find((button) => button.textContent === "Rename")!;
        expect(row.querySelector("form")).not.toBeNull();
        await click("Cancel");
        expect(window.document.activeElement).toBe(rename);
        await click("Rename");
        const form = container.querySelector("form")!;
        expect(form.classList.contains("arc-epic-form")).toBe(true);
        await click("Complete");
        const dialog = row.querySelector('[role="alertdialog"]')!;
        expect(window.document.activeElement?.textContent).toBe("Confirm");
        expect(row.querySelector("form")).toBe(form);
        await act(async () => { (dialog.querySelector(".ghost-btn") as HTMLButtonElement).click(); });
        expect(window.document.activeElement?.textContent).toBe("Complete");
        expect(row.querySelector("form")).toBe(form);
        await click("Complete");
        await act(async () => { form.dispatchEvent(new window.Event("submit", { bubbles: true, cancelable: true })); });
        expect(row.querySelector('[role="alertdialog"]')).toBeNull();
        expect(calls).not.toContainEqual([2, { name: "Voyage" }]);
        expect(window.document.activeElement).toBe(rename);
        await click("New epic");
        expect(container.querySelector("form .arc-create-actions")?.querySelectorAll("button")).toHaveLength(2);
        await click("Cancel");
        expect(window.document.activeElement?.textContent).toBe("New epic");
        await click("New epic");
        const input = container.querySelector("input")!;
        const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value")!.set!;
        await act(async () => { setter.call(input, "New voyage"); input.dispatchEvent(new window.Event("input", { bubbles: true })); });
        await act(async () => { container.querySelector("form")!.dispatchEvent(new window.Event("submit", { bubbles: true, cancelable: true })); });
        expect(calls).toContainEqual({ project: 1, name: "New voyage" });
        expect(window.document.activeElement?.textContent).toBe("New epic");
        await click("Complete");
        expect(row.querySelector('[role="alertdialog"]')).not.toBeNull();
        await click("Cancel");
        expect(window.document.activeElement?.textContent).toBe("Complete");
        await click("Complete");
        expect(container.querySelector(".arc-epic-confirmation[role=alertdialog]")).not.toBeNull();
        expect(calls).not.toContainEqual([2, { status: "completed" }]);
        await click("Confirm");
        expect(calls).toContainEqual([2, { status: "completed" }]);
        expect(window.document.activeElement).toBe(rename);
        await click("Archive");
        expect(row.querySelector('[role="alertdialog"]')).not.toBeNull();
        await click("Cancel");
        expect(window.document.activeElement?.textContent).toBe("Archive");
        await click("Archive");
        await click("Confirm");
        expect(calls).toContainEqual(["archive", 2]);
        expect(window.document.activeElement?.textContent).toBe("New epic");
        expect(container.querySelector('[data-arc-epic="2"]')).toBeNull();
        failCreate = true;
        await click("New epic");
        const retryInput = container.querySelector("input")!;
        await act(async () => { setter.call(retryInput, "Lost voyage"); retryInput.dispatchEvent(new window.Event("input", { bubbles: true })); });
        await act(async () => { container.querySelector("form")!.dispatchEvent(new window.Event("submit", { bubbles: true, cancelable: true })); });
        expect(container.textContent).toContain("epic may have been created");
        await act(async () => { container.querySelector("form")!.dispatchEvent(new window.Event("submit", { bubbles: true, cancelable: true })); });
        expect(calls.filter((item) => JSON.stringify(item) === JSON.stringify({ project: 1, name: "Lost voyage" }))).toHaveLength(1);
        expect(container.textContent).toContain("Refresh");
        expect(retryInput.value).toBe("Lost voyage");
        await click("Refresh");
        expect(retryInput.value).toBe("Lost voyage");
        expect((container.querySelector('button[type="submit"]') as HTMLButtonElement).disabled).toBe(false);
    } finally {
        await act(async () => { root.unmount(); });
        await window.happyDOM.close();
        for (const [key, descriptor] of previous) {
            if (descriptor) Object.defineProperty(globalThis, key, descriptor);
            else Reflect.deleteProperty(globalThis, key);
        }
    }
});

test("epic create refresh and rename preserve concurrent edits", async () => {
    let current = { ...epic };
    let mode: "unknown" | "conflict" | "success" = "unknown";
    let failRefresh = false;
    let releaseRefresh: (() => void) | undefined;
    const writes: unknown[] = [];
    const source: ProjectEpicsSource = {
        getEpic: async () => current,
        listEpics: async () => {
            if (failRefresh) throw new Error("Refresh failed");
            if (releaseRefresh) await new Promise<void>((resolve) => { releaseRefresh = resolve; });
            return { items: [current], nextCursor: null };
        },
        epicProgress: async () => [],
        createEpic: async (input) => {
            writes.push(input);
            if (mode === "unknown") throw new Error("disconnected");
            if (mode === "conflict") throw Object.assign(new Error("Record already exists"), { code: "conflict" });
            return epic;
        },
        updateEpic: async (ref, patch) => { writes.push([ref, patch]); current = { ...current, ...patch }; return current; },
        unarchiveEpic: async () => epic,
        archiveEpic: async () => epic,
    };
    const window = new Window({ url: "https://example.test" });
    const previous = new Map<string, PropertyDescriptor | undefined>();
    for (const [key, value] of Object.entries({ ...editorGlobals(window), window, document: window.document, navigator: window.navigator, HTMLElement: window.HTMLElement, Node: window.Node, Event: window.Event, MouseEvent: window.MouseEvent, IS_REACT_ACT_ENVIRONMENT: true })) {
        previous.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
        Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
    }
    const container = window.document.createElement("div");
    window.document.body.appendChild(container);
    const { createRoot } = await import("react-dom/client");
    const root = createRoot(container as unknown as HTMLElement);
    const button = (label: string) => [...container.querySelectorAll("button")].find((item) => item.textContent === label)!;
    const click = async (label: string) => { await act(async () => { button(label).click(); }); };
    const submit = async () => { await act(async () => { container.querySelector("form")!.dispatchEvent(new window.Event("submit", { bubbles: true, cancelable: true })); }); };
    const edit = async (value: string) => {
        const input = container.querySelector("input")!;
        const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value")!.set!;
        await act(async () => { setter.call(input, value); input.dispatchEvent(new window.Event("input", { bubbles: true })); });
    };
    try {
        await act(async () => { root.render(<ArcDesktopProvider><ProjectEpics project="1" projectName="General" source={source} /></ArcDesktopProvider>); });
        await click("Epics");
        await click("Rename");
        current = { ...current, name: "CLI voyage" };
        await submit();
        expect(writes).toEqual([]);
        expect(current.name).toBe("CLI voyage");
        await click("Rename");
        await edit("New name");
        await submit();
        expect(writes).toContainEqual([2, { name: "New name" }]);
        await click("New epic");
        await edit("Duplicate voyage");
        mode = "conflict";
        await submit();
        expect(container.querySelector('[role="alert"]')?.textContent).toContain('epic named "Duplicate voyage" already exists in General');
        expect(container.querySelector("input")?.value).toBe("Duplicate voyage");
        expect(window.document.activeElement === container.querySelector("input")).toBe(true);
        mode = "unknown";
        await submit();
        expect(container.textContent).toContain("epic may have been created");
        failRefresh = true;
        await click("Refresh");
        expect(button("Create epic").disabled).toBe(true);
        expect(container.textContent).toContain("Refresh failed");
        failRefresh = false;
        releaseRefresh = () => {};
        await click("Refresh");
        expect(button("Refreshing...").disabled).toBe(true);
        expect(button("Create epic").disabled).toBe(true);
        await act(async () => { releaseRefresh!(); });
        expect(button("Create epic").disabled).toBe(false);
        expect(container.querySelector("input")?.value).toBe("Duplicate voyage");
    } finally {
        await act(async () => { root.unmount(); });
        await window.happyDOM.close();
        for (const [key, descriptor] of previous) {
            if (descriptor) Object.defineProperty(globalThis, key, descriptor);
            else Reflect.deleteProperty(globalThis, key);
        }
    }
});

test("external completion closes the confirmation and reports the change", async () => {
    const window = new Window({ url: "https://example.test" });
    const previous = new Map<string, PropertyDescriptor | undefined>();
    for (const [key, value] of Object.entries({ window, document: window.document, navigator: window.navigator, HTMLElement: window.HTMLElement, Node: window.Node, Event: window.Event, MouseEvent: window.MouseEvent, IS_REACT_ACT_ENVIRONMENT: true })) {
        previous.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
        Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
    }
    let current = { ...epic };
    const source: ProjectEpicsSource = {
        listEpics: async () => ({ items: [current], nextCursor: null }),
        getEpic: async () => current,
        epicProgress: async () => [],
        createEpic: async () => epic,
        updateEpic: async () => epic,
        unarchiveEpic: async () => epic,
        archiveEpic: async () => epic,
    };
    const row = { id: "1", title: "General", status: "planned", place: "ship", summary: "", createdAt: 0, updatedAt: 0, progress: { state: "ready" as const, value: { doneTasks: 0, totalTasks: 0 } } };
    const container = window.document.createElement("div");
    window.document.body.appendChild(container);
    const { createRoot } = await import("react-dom/client");
    const root = createRoot(container as unknown as HTMLElement);
    const button = (label: string) => [...container.querySelectorAll("button")].find((item) => item.textContent === label)!;
    try {
        await act(async () => { root.render(<ArcDesktopProvider><ArcProjectsPage rows={{ state: "ready", value: [row] }} display={{ ...defaultArcDisplay("projects"), layout: "list" }} onDisplayChange={() => {}} epicSource={source} archiveLookup={{ getProject: async () => ({ ...epic, archivedAt: null }), getEpic: async () => current }} /></ArcDesktopProvider>); });
        await act(async () => { button("Epics").click(); });
        await act(async () => { button("Complete").focus(); button("Complete").click(); });
        await act(async () => { (container.querySelector('[role="alertdialog"] button') as HTMLButtonElement).focus(); });
        current = { ...current, status: "completed" };
        await act(async () => { await new Promise((resolve) => setTimeout(resolve, 3200)); });
        expect(container.querySelector('[role="alertdialog"]') === null).toBe(true);
        expect(container.textContent).toContain('Epic "Voyage" was completed.');
        expect(window.document.activeElement === container.querySelector("h1")).toBe(true);
    } finally {
        await act(async () => { root.unmount(); });
        await window.happyDOM.close();
        for (const [key, descriptor] of previous) {
            if (descriptor) Object.defineProperty(globalThis, key, descriptor);
            else Reflect.deleteProperty(globalThis, key);
        }
    }
}, 10000);

test("epic save does not steal focus moved during the request", async () => {
    let finish!: (value: Epic) => void;
    const source: ProjectEpicsSource = {
        getEpic: async () => epic,
        listEpics: async () => ({ items: [epic], nextCursor: null }),
        epicProgress: async () => [],
        createEpic: async () => new Promise((resolve) => { finish = resolve; }),
        updateEpic: async () => epic,
        unarchiveEpic: async () => epic,
        archiveEpic: async () => epic,
    };
    const window = new Window({ url: "https://example.test" });
    const previous = new Map<string, PropertyDescriptor | undefined>();
    for (const [key, value] of Object.entries({ ...editorGlobals(window), window, document: window.document, navigator: window.navigator, HTMLElement: window.HTMLElement, Node: window.Node, Event: window.Event, MouseEvent: window.MouseEvent, IS_REACT_ACT_ENVIRONMENT: true })) {
        previous.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
        Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
    }
    const container = window.document.createElement("div");
    window.document.body.appendChild(container);
    const { createRoot } = await import("react-dom/client");
    const root = createRoot(container as unknown as HTMLElement);
    const button = (label: string) => [...container.querySelectorAll("button")].find((item) => item.textContent === label)!;
    try {
        await act(async () => { root.render(<ArcDesktopProvider><ProjectEpics project="1" projectName="General" source={source} /></ArcDesktopProvider>); });
        await act(async () => { button("Epics").click(); });
        await act(async () => { button("New epic").click(); });
        const input = container.querySelector("input")!;
        await act(async () => {
            Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value")!.set!.call(input, "Crow");
            input.dispatchEvent(new window.Event("input", { bubbles: true }));
            input.focus();
            input.closest("form")!.dispatchEvent(new window.Event("submit", { bubbles: true, cancelable: true }));
        });
        await act(async () => { button("Epics").focus(); });
        await act(async () => { finish(epic); });
        expect(window.document.activeElement).toBe(button("Epics"));
        expect(container.querySelector("form")).toBeNull();
    } finally {
        await act(async () => { root.unmount(); });
        await window.happyDOM.close();
        for (const [key, descriptor] of previous) {
            if (descriptor) Object.defineProperty(globalThis, key, descriptor);
            else Reflect.deleteProperty(globalThis, key);
        }
    }
});

test("paging restores its control or list without stealing moved focus", async () => {
    let release: ((value: { items: Epic[]; nextCursor: string | null }) => void) | undefined;
    const source: ProjectEpicsSource = {
        getEpic: async () => epic,
        listEpics: async (options) => options.cursor === null
            ? { items: [epic], nextCursor: "next" }
            : new Promise((resolve) => { release = resolve; }),
        epicProgress: async () => [],
        createEpic: async () => epic,
        updateEpic: async () => epic,
        unarchiveEpic: async () => epic,
        archiveEpic: async () => epic,
    };
    const window = new Window({ url: "https://example.test" });
    const previous = new Map<string, PropertyDescriptor | undefined>();
    for (const [key, value] of Object.entries({ window, document: window.document, navigator: window.navigator, HTMLElement: window.HTMLElement, Node: window.Node, Event: window.Event, MouseEvent: window.MouseEvent, IS_REACT_ACT_ENVIRONMENT: true })) {
        previous.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
        Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
    }
    const container = window.document.createElement("div");
    window.document.body.appendChild(container);
    const { createRoot } = await import("react-dom/client");
    const root = createRoot(container as unknown as HTMLElement);
    const button = (label: string) => [...container.querySelectorAll("button")].find((item) => item.textContent === label)!;
    try {
        await act(async () => { root.render(<ArcDesktopProvider><ProjectEpics project="1" projectName="General" source={source} /></ArcDesktopProvider>); });
        await act(async () => { button("Epics").click(); });
        await act(async () => { button("Next").focus(); button("Next").click(); });
        await act(async () => { release!({ items: [epic], nextCursor: null }); });
        expect(window.document.activeElement).toBe(container.querySelector(".arc-epic-list"));
        await act(async () => { button("Back").focus(); button("Back").click(); });
        expect(window.document.activeElement).toBe(container.querySelector(".arc-epic-list"));
        await act(async () => { button("Next").focus(); button("Next").click(); });
        await act(async () => { button("New epic").focus(); });
        await act(async () => { release!({ items: [epic], nextCursor: "more" }); });
        expect(window.document.activeElement).toBe(button("New epic"));
        await act(async () => { button("Back").focus(); button("Back").click(); });
        await act(async () => { button("Next").focus(); button("Next").click(); });
        await act(async () => { release!({ items: [epic], nextCursor: "more" }); });
        expect(window.document.activeElement).toBe(button("Next"));
    } finally {
        await act(async () => { root.unmount(); });
        await window.happyDOM.close();
        for (const [key, descriptor] of previous) {
            if (descriptor) Object.defineProperty(globalThis, key, descriptor);
            else Reflect.deleteProperty(globalThis, key);
        }
    }
});

test("focused epic controls recover only for verified external archives", async () => {
    const window = new Window({ url: "https://example.test" });
    const previous = new Map<string, PropertyDescriptor | undefined>();
    for (const [key, value] of Object.entries({ window, document: window.document, navigator: window.navigator, HTMLElement: window.HTMLElement, Node: window.Node, Event: window.Event, MouseEvent: window.MouseEvent, IS_REACT_ACT_ENVIRONMENT: true })) {
        previous.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
        Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
    }
    const container = window.document.createElement("div");
    window.document.body.appendChild(container);
    const { createRoot } = await import("react-dom/client");
    const root = createRoot(container as unknown as HTMLElement);
    const source: ProjectEpicsSource = {
        getEpic: async () => epic,
        listEpics: async (options) => options.cursor === "next"
            ? { items: [], nextCursor: null }
            : { items: [epic], nextCursor: "next" },
        epicProgress: async () => [],
        createEpic: async () => epic,
        updateEpic: async () => epic,
        unarchiveEpic: async () => epic,
        archiveEpic: async () => epic,
    };
    const row = { id: "1", title: "General", status: "planned", place: "ship", summary: "", createdAt: 0, updatedAt: 0, progress: { state: "ready" as const, value: { doneTasks: 0, totalTasks: 0 } } };
    const observerPrototype = window.MutationObserver.prototype;
    const originalObserve = observerPrototype.observe;
    const originalDisconnect = observerPrototype.disconnect;
    const pageObservers = new Set<MutationObserver>();
    observerPrototype.observe = function (target, options) {
        if (target === container.querySelector(".arc-page-scroll")) pageObservers.add(this as unknown as MutationObserver);
        return originalObserve.call(this, target, options);
    };
    observerPrototype.disconnect = function () {
        pageObservers.delete(this as unknown as MutationObserver);
        return originalDisconnect.call(this);
    };
    let projectArchived = false;
    let epicArchived = false;
    let calls = 0;
    let releaseProject: (() => void) | null = null;
    let delayProject = false;
    const lookup = {
        getProject: async () => {
            calls++;
            if (delayProject) await new Promise<void>((resolve) => { releaseProject = resolve; });
            return { ...epic, name: "General", archivedAt: projectArchived ? "2026-01-02" : null };
        },
        getEpic: async () => { calls++; return { ...epic, archivedAt: epicArchived ? "2026-01-02" : null }; },
    };
    const render = async (show: boolean, layout: "list" | "board" = "list") => {
        await act(async () => { root.render(<ArcDesktopProvider><ArcProjectsPage rows={{ state: "ready", value: show ? [row] : [] }} display={{ ...defaultArcDisplay("projects"), layout }} onDisplayChange={() => {}} epicSource={source} archiveLookup={lookup} /></ArcDesktopProvider>); });
    };
    const button = (name: string) => [...container.querySelectorAll("button")].find((item) => item.textContent === name)!;
    const open = async (action: string) => {
        await act(async () => { button("Epics").click(); });
        await act(async () => { button(action).click(); });
        const control = action === "Rename" ? container.querySelector("[data-arc-epic] input")! : container.querySelector('[role="alertdialog"] button')!;
        await act(async () => { (control as HTMLInputElement).focus(); });
        expect(window.document.activeElement).toBe(control);
    };
    try {
        await render(true);
        expect(pageObservers.size).toBe(0);
        await open("Rename");
        expect(pageObservers.size).toBe(1);
        projectArchived = true;
        await render(false);
        await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
        expect(window.document.activeElement).toBe(container.querySelector("h1"));
        expect(pageObservers.size).toBe(0);
        expect(container.querySelector('[role="status"]')?.textContent).toContain('Project "General" was archived.');
        expect(calls).toBe(1);

        projectArchived = false;
        await render(true);
        await open("Rename");
        await render(false);
        await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
        expect(window.document.activeElement).not.toBe(container.querySelector("h1"));
        expect(calls).toBe(3);

        await render(true);
        await open("Rename");
        const beforePaging = calls;
        await act(async () => { button("Next").click(); await new Promise((resolve) => setTimeout(resolve, 0)); });
        expect(calls).toBe(beforePaging);
        expect(window.document.activeElement).not.toBe(container.querySelector("h1"));
        await act(async () => { button("Back").click(); });
        await act(async () => { button("Cancel").click(); });
        await act(async () => { button("Archive").click(); });
        await act(async () => { (container.querySelector('[role="alertdialog"] button') as HTMLButtonElement).focus(); });
        const epicRow = container.querySelector('[data-arc-epic="2"]')!;
        epicArchived = true;
        await act(async () => { epicRow.remove(); await new Promise((resolve) => setTimeout(resolve, 0)); });
        expect(window.document.activeElement).toBe(container.querySelector("h1"));
        expect(container.querySelector('[role="status"]')?.textContent).toContain('Epic "Voyage" was archived.');

        epicArchived = true;
        for (const action of ["Rename", "Archive", "Complete"]) {
            await render(false);
            await render(true);
            await act(async () => { button("Epics").click(); });
            const opener = button(action);
            await act(async () => { opener.focus(); });
            expect(pageObservers.size).toBe(0);
            await act(async () => { opener.click(); });
            await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
            expect(window.document.activeElement === (action === "Rename" ? opener : button("Confirm"))).toBe(true);
            expect(pageObservers.size).toBe(1);
            await render(false);
            await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
            expect(window.document.activeElement === container.querySelector("h1")).toBe(true);
            expect(pageObservers.size).toBe(0);
        }

        await render(false);
        await render(true);
        await act(async () => { button("Epics").click(); });
        await act(async () => { button("Rename").focus(); button("Rename").click(); });
        await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
        const editor = container.querySelector('[data-arc-epic] form')!;
        expect(editor).not.toBeNull();
        await act(async () => { editor.remove(); await new Promise((resolve) => setTimeout(resolve, 0)); });
        expect(window.document.activeElement).toBe(container.querySelector("h1"));
        expect(container.textContent).toContain('Epic "Voyage" was archived.');

        epicArchived = false;
        projectArchived = true;
        delayProject = true;
        await render(false);
        await render(true);
        await open("Rename");
        await render(true, "board");
        await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
        expect(releaseProject).not.toBeNull();
        const outside = window.document.createElement("button");
        window.document.body.appendChild(outside);
        await act(async () => { outside.focus(); });
        expect(window.document.activeElement === outside).toBe(true);
        const beforeRelease = calls;
        await act(async () => { releaseProject!(); });
        expect(calls).toBe(beforeRelease);
        expect(window.document.activeElement).toBe(outside);
        expect(container.textContent).not.toContain('Epic "Voyage" was archived.');
        expect(pageObservers.size).toBe(0);
    } finally {
        await act(async () => { root.unmount(); });
        observerPrototype.observe = originalObserve;
        observerPrototype.disconnect = originalDisconnect;
        await window.happyDOM.close();
        for (const [key, descriptor] of previous) {
            if (descriptor) Object.defineProperty(globalThis, key, descriptor);
            else Reflect.deleteProperty(globalThis, key);
        }
    }
});

test("an archived project restores focus from its populated board editor", async () => {
    const window = new Window({ url: "https://example.test" });
    const previous = new Map<string, PropertyDescriptor | undefined>();
    const globals = {
        window, document: window.document, navigator: window.navigator, HTMLElement: window.HTMLElement,
        Node: window.Node, Event: window.Event, IS_REACT_ACT_ENVIRONMENT: true,
        IntersectionObserver: undefined, ResizeObserver: undefined,
        requestAnimationFrame: window.requestAnimationFrame.bind(window),
        cancelAnimationFrame: window.cancelAnimationFrame.bind(window),
    };
    for (const [key, value] of Object.entries(globals)) {
        previous.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
        Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
    }
    window.HTMLElement.prototype.getBoundingClientRect = () => ({
        x: 0, y: 0, left: 0, right: 100, top: 0, bottom: 100, width: 100, height: 100, toJSON: () => ({}),
    });
    const row: ArcProjectCard = { id: "1", title: "General", status: "planned", place: "ship", summary: "", createdAt: 0, updatedAt: 0, progress: { state: "ready", value: { doneTasks: 0, totalTasks: 0 } } };
    const source: ProjectEpicsSource = {
        getEpic: async () => epic,
        listEpics: async () => ({ items: [epic], nextCursor: null }),
        epicProgress: async () => [],
        createEpic: async () => epic,
        updateEpic: async () => epic,
        unarchiveEpic: async () => epic,
        archiveEpic: async () => epic,
    };
    let archived = false;
    const controller = new ArcBoardController<string, ArcProjectCard, string, string>({
        filter: "all", visibility: { isVisible: () => true, subscribe: () => () => {} },
        clock: { setInterval: () => 1, clearInterval: () => {}, setTimeout: () => 1, clearTimeout: () => {} },
        budget: new ArcRequestBudget(),
        count: async () => ({ groups: archived ? [] : [{ key: "planned", count: 1 }], nextCursor: null }),
        list: async () => ({ items: [row], nextCursor: null }),
        groupQuery: (_filter, key) => key, samePage: () => false, sameError: Object.is,
    });
    const board = { controller, groupKey: (key: string) => key, groupLabel: (key: string) => key };
    const archiveLookup = {
        getProject: async () => ({ ...epic, name: "General", archivedAt: archived ? "2026-01-02" : null }),
        getEpic: async () => epic,
    };
    const container = window.document.createElement("div");
    window.document.body.appendChild(container);
    const { createRoot } = await import("react-dom/client");
    const root = createRoot(container as unknown as HTMLElement);
    const flush = async () => { for (let index = 0; index < 40; index++) await Promise.resolve(); };
    const button = (label: string) => [...container.querySelectorAll("button")].find((item) => item.textContent === label)!;
    try {
        await act(async () => {
            root.render(<ArcDesktopProvider><ArcProjectsPage rows={{ state: "ready", value: [row] }}
                display={{ ...defaultArcDisplay("projects"), layout: "board" }} onDisplayChange={() => {}}
                board={board} epicSource={source} archiveLookup={archiveLookup} /></ArcDesktopProvider>);
            await flush();
        });
        expect(container.querySelector(".arc-board [data-arc-project='1']")).not.toBeNull();
        await act(async () => { button("Epics").click(); await flush(); });
        await act(async () => { button("Rename").focus(); button("Rename").click(); await flush(); });
        const input = container.querySelector<HTMLInputElement>("[data-arc-epic] input")!;
        await act(async () => { input.focus(); });
        expect(window.document.activeElement).toBe(input);
        archived = true;
        await act(async () => { controller.refreshNow(); await flush(); });
        await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
        expect(container.querySelector("[data-arc-project='1']")).toBeNull();
        expect(window.document.activeElement).toBe(container.querySelector("h1"));
        expect(container.textContent).toContain('Project "General" was archived.');
    } finally {
        await act(async () => { root.unmount(); });
        controller.dispose();
        await window.happyDOM.close();
        for (const [key, descriptor] of previous) {
            if (descriptor) Object.defineProperty(globalThis, key, descriptor);
            else Reflect.deleteProperty(globalThis, key);
        }
    }
});

test("General has no project mutation controls", () => {
    const markup = renderToStaticMarkup(<ArcProjectsPage rows={{ state: "ready", value: [{ id: "1", title: "General", status: "planned", place: "ship", summary: "", createdAt: 0, updatedAt: 0, progress: { state: "ready", value: { doneTasks: 0, totalTasks: 0 } } }] }} display={{ ...defaultArcDisplay("projects"), layout: "list" }} onDisplayChange={() => {}} />);
    expect(markup).toContain("General");
    expect(markup).toContain('<div class="arc-progress"><progress');
    expect(markup).not.toContain(">Rename</button>");
    expect(markup).not.toContain(">Complete</button>");
    expect(markup).not.toContain(">Archive</button>");
    const desktop = renderToStaticMarkup(<ArcDesktopProvider><ArcProjectsPage rows={{ state: "ready", value: [{ id: "1", title: "General", status: "planned", place: "ship", summary: "", createdAt: 0, updatedAt: 0, progress: { state: "ready", value: { doneTasks: 0, totalTasks: 0 } } }] }} display={{ ...defaultArcDisplay("projects"), layout: "list" }} onDisplayChange={() => {}} /></ArcDesktopProvider>);
    expect(desktop).toContain('class="icon arc-group-chevron"');
    expect(desktop).toContain('<progress class="arc-progress-track"');
    expect(markup).not.toContain('class="icon arc-group-chevron"');
});

test("archive focuses the next surviving epic, then the previous, then New epic", async () => {
    let items = [1, 2, 3].map((key) => ({ ...epic, key, name: `Voyage ${key}` }));
    const source: ProjectEpicsSource = {
        getEpic: async () => epic,
        listEpics: async () => ({ items, nextCursor: null }),
        epicProgress: async () => [],
        createEpic: async () => epic,
        updateEpic: async () => epic,
        unarchiveEpic: async () => epic,
        archiveEpic: async (key) => {
            items = items.filter((item) => item.key !== key);
            return epic;
        },
    };
    const window = new Window({ url: "https://example.test" });
    const previous = new Map<string, PropertyDescriptor | undefined>();
    for (const [key, value] of Object.entries({ window, document: window.document, navigator: window.navigator, HTMLElement: window.HTMLElement, Node: window.Node, Event: window.Event, MouseEvent: window.MouseEvent, IS_REACT_ACT_ENVIRONMENT: true })) {
        previous.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
        Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
    }
    const container = window.document.createElement("div");
    window.document.body.appendChild(container);
    const { createRoot } = await import("react-dom/client");
    const root = createRoot(container as unknown as HTMLElement);
    const button = (root: ParentNode, label: string) => [...root.querySelectorAll("button")].find((item) => item.textContent === label)!;
    const click = async (target: HTMLButtonElement) => { await act(async () => { target.click(); }); };
    const archive = async (key: number) => {
        const row = container.querySelector(`[data-arc-epic="${key}"]`)!;
        await click(button(row, "Archive"));
        await click(button(row, "Confirm"));
    };
    try {
        await act(async () => { root.render(<ArcDesktopProvider><ProjectEpics project="1" projectName="General" source={source} /></ArcDesktopProvider>); });
        await click(button(container, "Epics"));
        await archive(2);
        expect(window.document.activeElement).toBe(button(container.querySelector('[data-arc-epic="3"]')!, "Rename"));
        await archive(3);
        expect(window.document.activeElement).toBe(button(container.querySelector('[data-arc-epic="1"]')!, "Rename"));
        await archive(1);
        expect(window.document.activeElement).toBe(button(container, "New epic"));
    } finally {
        await act(async () => { root.unmount(); });
        await window.happyDOM.close();
        for (const [key, descriptor] of previous) {
            if (descriptor) Object.defineProperty(globalThis, key, descriptor);
            else Reflect.deleteProperty(globalThis, key);
        }
    }
});

test("epic actions restore focus after paging away and back", async () => {
    const other = { ...epic, key: 3, name: "Next voyage" };
    const source: ProjectEpicsSource = {
        getEpic: async () => epic,
        listEpics: async (options) => options.cursor === "second"
            ? { items: [other], nextCursor: null }
            : { items: [epic], nextCursor: "second" },
        epicProgress: async () => [],
        createEpic: async () => epic,
        updateEpic: async () => epic,
        unarchiveEpic: async () => epic,
        archiveEpic: async () => epic,
    };
    const window = new Window({ url: "https://example.test" });
    const previous = new Map<string, PropertyDescriptor | undefined>();
    for (const [key, value] of Object.entries({ window, document: window.document, navigator: window.navigator, HTMLElement: window.HTMLElement, Node: window.Node, Event: window.Event, MouseEvent: window.MouseEvent, IS_REACT_ACT_ENVIRONMENT: true })) {
        previous.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
        Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
    }
    const container = window.document.createElement("div");
    window.document.body.appendChild(container);
    const { createRoot } = await import("react-dom/client");
    const root = createRoot(container as unknown as HTMLElement);
    const button = (parent: ParentNode, label: string) => [...parent.querySelectorAll("button")].find((item) => item.textContent === label)!;
    const row = () => container.querySelector('[data-arc-epic="2"]')!;
    const click = async (target: HTMLButtonElement) => {
        await act(async () => { target.click(); });
    };
    const leaveAndReturn = async () => {
        await click(button(container, "Next"));
        expect(container.querySelector('[data-arc-epic="2"]')).toBeNull();
        await click(button(container, "Back"));
        expect(row()).not.toBeNull();
    };
    try {
        await act(async () => { root.render(<ArcDesktopProvider><ProjectEpics project="1" projectName="General" source={source} /></ArcDesktopProvider>); });
        await click(button(container, "Epics"));
        const originalRename = button(row(), "Rename");
        await click(originalRename);
        await leaveAndReturn();
        expect(originalRename.isConnected).toBe(false);
        expect(row().querySelector("form")).not.toBeNull();
        await click(button(row(), "Cancel"));
        expect(window.document.activeElement).toBe(button(row(), "Rename"));

        for (const action of ["Complete", "Archive"]) {
            const original = button(row(), action);
            await click(original);
            await leaveAndReturn();
            expect(original.isConnected).toBe(false);
            expect(row().querySelector('[role="alertdialog"]')).not.toBeNull();
            await click(button(row(), "Cancel"));
            expect(window.document.activeElement).toBe(button(row(), action));
        }

        await click(button(row(), "Rename"));
        await leaveAndReturn();
        await act(async () => { row().querySelector("form")!.dispatchEvent(new window.Event("submit", { bubbles: true, cancelable: true })); });
        expect(window.document.activeElement).toBe(button(row(), "Rename"));
    } finally {
        await act(async () => { root.unmount(); });
        await window.happyDOM.close();
        for (const [key, descriptor] of previous) {
            if (descriptor) Object.defineProperty(globalThis, key, descriptor);
            else Reflect.deleteProperty(globalThis, key);
        }
    }
});

test("archived epic toggle resets paging and ignores a stale page", async () => {
    const window = new Window({ url: "https://example.test" });
    const previous = new Map<string, PropertyDescriptor | undefined>();
    for (const [key, value] of Object.entries({ window, document: window.document, navigator: window.navigator, HTMLElement: window.HTMLElement, Node: window.Node, Event: window.Event, MouseEvent: window.MouseEvent, IS_REACT_ACT_ENVIRONMENT: true })) {
        previous.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
        Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
    }
    let release!: (page: { items: Epic[]; nextCursor: null }) => void;
    let oldSignal: AbortSignal | undefined;
    const calls: unknown[] = [];
    const archived = { ...epic, archivedAt: "2026-01-02" };
    const source: ProjectEpicsSource = {
        listEpics: async (options, signal) => {
            calls.push(options);
            if (options.cursor) {
                oldSignal = signal;
                return new Promise((resolve) => { release = resolve; });
            }
            return { items: [options.includeArchived ? archived : epic], nextCursor: "next" };
        },
        getEpic: async () => epic,
        epicProgress: async () => [{ epic: 2, total: 4, done: 2, open: 2, blocked: 0, percentDone: 50 }],
        createEpic: async () => epic,
        updateEpic: async () => epic,
        archiveEpic: async () => epic,
        unarchiveEpic: async () => epic,
    };
    const container = window.document.createElement("div");
    window.document.body.appendChild(container);
    const { createRoot } = await import("react-dom/client");
    const root = createRoot(container as unknown as HTMLElement);
    const button = (label: string) => [...container.querySelectorAll("button")].find((item) => item.textContent === label)!;
    try {
        await act(async () => { root.render(<ArcDesktopProvider><ProjectEpics project="1" projectName="General" source={source} /></ArcDesktopProvider>); });
        await act(async () => { button("Epics").click(); });
        expect(button("Show archived").getAttribute("aria-pressed")).toBe("false");
        await act(async () => { button("Next").click(); });
        await act(async () => { button("Show archived").click(); });
        expect(oldSignal?.aborted).toBe(true);
        expect(calls).toContainEqual({ project: 1, cursor: null, limit: 25, includeArchived: true });
        expect(button("Show archived").getAttribute("aria-pressed")).toBe("true");
        expect(container.textContent).toContain("Archived");
        expect(container.textContent).toContain("2/4 (50%)");
        expect(button("Unarchive")).toBeDefined();
        expect([...container.querySelectorAll('[data-arc-epic-action]')].map((item) => item.textContent)).toEqual(["Unarchive"]);
        await act(async () => { release({ items: [{ ...epic, name: "Stale page" }], nextCursor: null }); });
        expect(container.textContent).not.toContain("Stale page");
        await act(async () => { button("Show archived").click(); });
        expect(button("Show archived").getAttribute("aria-pressed")).toBe("false");
        expect(container.textContent).toContain("Rename");
    } finally {
        await act(async () => { root.unmount(); });
        await window.happyDOM.close();
        for (const [key, descriptor] of previous) {
            if (descriptor) Object.defineProperty(globalThis, key, descriptor);
            else Reflect.deleteProperty(globalThis, key);
        }
    }
});

for (const action of ["Reopen", "Unarchive"] as const) {
    test(`${action} handles failure, unknown outcome and successful focus`, async () => {
        const window = new Window({ url: "https://example.test" });
        const previous = new Map<string, PropertyDescriptor | undefined>();
        for (const [key, value] of Object.entries({ window, document: window.document, navigator: window.navigator, HTMLElement: window.HTMLElement, Node: window.Node, Event: window.Event, MouseEvent: window.MouseEvent, IS_REACT_ACT_ENVIRONMENT: true })) {
            previous.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
            Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
        }
        let current: Epic = { ...epic, status: "completed", archivedAt: action === "Unarchive" ? "2026-01-02" : null };
        let mode: "pending" | "failure" | "unknown" | "success" = "pending";
        let release!: () => void;
        const writes: unknown[] = [];
        const change = async (value: unknown) => {
            writes.push(value);
            if (mode === "pending") await new Promise<void>((resolve) => { release = resolve; });
            if (mode === "failure") throw Object.assign(new Error("Refused"), { code: "invalid_request" });
            if (mode === "unknown") throw new Error("disconnected");
            current = action === "Unarchive" ? { ...current, archivedAt: null } : { ...current, status: "in_progress" };
            return current;
        };
        const source: ProjectEpicsSource = {
            listEpics: async () => ({ items: [current], nextCursor: null }),
            getEpic: async () => current,
            epicProgress: async () => [],
            createEpic: async () => epic,
            updateEpic: async (ref, patch) => change([ref, patch]),
            archiveEpic: async () => epic,
            unarchiveEpic: async (ref) => change(["unarchive", ref]),
        };
        const container = window.document.createElement("div");
        window.document.body.appendChild(container);
        const { createRoot } = await import("react-dom/client");
        const root = createRoot(container as unknown as HTMLElement);
        const button = (label: string) => [...container.querySelectorAll("button")].find((item) => item.textContent === label)!;
        const click = async (label: string) => { await act(async () => { button(label).focus(); button(label).click(); }); };
        try {
            await act(async () => { root.render(<ArcDesktopProvider><ProjectEpics project="1" projectName="General" source={source} /></ArcDesktopProvider>); });
            await click("Epics");
            if (action === "Unarchive") await click("Show archived");
            await click(action);
            await click("Confirm");
            expect(button("Confirm").disabled).toBe(true);
            expect(button("Cancel").disabled).toBe(true);
            mode = "failure";
            await act(async () => { release(); });
            expect(container.textContent).toContain("Refused");
            expect(button("Confirm").disabled).toBe(false);
            mode = "unknown";
            await click("Confirm");
            expect(container.textContent).toContain("outcome is unknown");
            expect(button("Confirm").disabled).toBe(true);
            await click("Refresh");
            expect(button("Confirm").disabled).toBe(false);
            mode = "success";
            await click("Confirm");
            expect(writes).toHaveLength(3);
            expect(writes[2]).toEqual(action === "Unarchive" ? ["unarchive", 2] : [2, { status: "in_progress" }]);
            expect(window.document.activeElement).toBe(button("Rename"));
            expect(container.textContent).toContain(action === "Unarchive" ? "Completed" : "In progress");
        } finally {
            await act(async () => { root.unmount(); });
            await window.happyDOM.close();
            for (const [key, descriptor] of previous) {
                if (descriptor) Object.defineProperty(globalThis, key, descriptor);
                else Reflect.deleteProperty(globalThis, key);
            }
        }
    });
}
