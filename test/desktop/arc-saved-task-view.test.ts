import { afterEach, expect, test } from "bun:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

import { arcListOptionTypes } from "../../packages/arc/src/operation-validation.ts";
import type { JsonObject, SavedFilter } from "../../packages/arc/src/types.ts";
import { defaultArcDisplay, readArcDisplay } from "../../clients/ui/src/pages/arc/helpers.ts";
import { ArcTasksPage } from "../../clients/ui/src/pages/arc/TasksPage.tsx";
import { FILTER_KEYS, openSavedTaskView, savedTaskInput } from "../../clients/ui/src/pages/arc/saved-task-view.ts";
import { useArcDisplay } from "../../clients/ui/src/pages/arc/use-arc-display.ts";
import type { ArcDisplaySettings, ArcPageName } from "../../clients/ui/src/pages/arc/types.ts";

const oldWindow = Object.getOwnPropertyDescriptor(globalThis, "window");

afterEach(() => {
    if (oldWindow) Object.defineProperty(globalThis, "window", oldWindow);
    else Reflect.deleteProperty(globalThis, "window");
});

function filter(): SavedFilter {
    return {
        id: 5,
        name: "Crow's voyage",
        filter: { q: "treasure", status: "ready", maxPriority: 2, project: "Voyage", openOnly: true },
        view: { layout: "board", groupBy: "project", order: "priority", properties: ["id", "place"] },
        createdAt: "2026-11-29T00:00:00Z",
        updatedAt: "2026-11-29T00:00:00Z",
    };
}

test("opening a saved filter restores its criteria and its independent view", () => {
    const opened = openSavedTaskView(filter());
    expect(opened.filter).toEqual(filter().filter);
    expect(opened.display).toEqual({
        layout: "board",
        groupBy: "project",
        order: "priority",
        properties: ["id", "place"],
    });
    expect(savedTaskInput("Crow's voyage", opened.filter, opened.display)).toEqual({
        name: "Crow's voyage",
        filter: filter().filter,
        view: filter().view,
    });
});

test("a saved filter is visible in the Tasks controls before rows load", () => {
    const opened = openSavedTaskView(filter());
    const markup = renderToStaticMarkup(createElement(ArcTasksPage, {
        rows: { state: "unknown" },
        display: opened.display,
        initialFilter: opened.filter,
        onDisplayChange: () => {},
        onOpenTask: () => {},
    }));
    expect(markup).toContain('value="treasure"');
    expect(markup).toContain('value="name:Voyage" selected=""');
    expect(markup).toContain('value="ready" selected=""');
    expect(markup).toContain('value="2" selected=""');
    expect(markup).toContain('aria-pressed="true"');
});

test("saved filters preserve the new controls and selected values before choices load", () => {
    const criteria: JsonObject = {
        project: 5, assignee: "Crow", session: "sail-1", commentKind: "",
        staleAfterMs: 600_000, openOnly: false,
    };
    const opened = openSavedTaskView({ ...filter(), filter: criteria });
    expect(opened.filter).toEqual(criteria);
    expect(savedTaskInput("Crow", opened.filter, opened.display).filter).toEqual(criteria);
    const markup = renderToStaticMarkup(createElement(ArcTasksPage, {
        rows: { state: "unknown" }, display: opened.display, initialFilter: opened.filter,
        onDisplayChange: () => {}, onOpenTask: () => {},
    }));
    for (const value of ["number:5", "name:Crow", "sail-1", "kind:"]) {
        expect(markup).toContain(`value="${value}" selected=""`);
    }
    expect(markup).toMatch(/aria-pressed="true"[^>]*>Stale/);
    const nullCriteria: JsonObject = { project: null, assignee: null };
    const nullView = openSavedTaskView({ ...filter(), filter: nullCriteria });
    expect(nullView.filter).toEqual(nullCriteria);
    expect(savedTaskInput("Crow", nullView.filter, nullView.display).filter).toEqual(nullCriteria);
});

test("saved epic filters and grouping round-trip", () => {
    for (const epic of [null, 7, "Voyage"] as const) {
        const saved = { ...filter(), filter: { epic }, view: { ...filter().view, groupBy: "epic" } };
        const opened = openSavedTaskView(saved);
        expect(opened.filter).toEqual({ epic });
        expect(opened.display.groupBy).toBe("epic");
        expect(savedTaskInput("Crow", opened.filter, opened.display).filter).toEqual({ epic });
        expect(savedTaskInput("Crow", opened.filter, opened.display).view.groupBy).toBe("epic");
    }
});

test("saved views accept default grouping and recently updated order", () => {
    const saved = { ...filter(), view: { ...filter().view, groupBy: null, order: "recently_updated" } };
    const display = openSavedTaskView(saved).display;
    expect(display.groupBy).toBe(defaultArcDisplay("tasks").groupBy);
    expect(display.order).toBe("updated");
});

test("unsupported saved criteria and views do not silently change meaning", () => {
    const unsupported: JsonObject[] = [
        { parent: "crow/ship/1" }, { project: -1 }, { epic: 0 }, { maxPriority: 0 }, { staleAfterMs: 0 },
    ];
    for (const criteria of unsupported) {
        expect(() => openSavedTaskView({ ...filter(), filter: criteria })).toThrow("cannot use");
    }
    expect(() => openSavedTaskView({ ...filter(), view: { ...filter().view, groupBy: "unknown" } })).toThrow("cannot use");
    expect(() => openSavedTaskView({ ...filter(), view: { ...filter().view, order: "unknown" } })).toThrow("cannot use");
    expect(() => savedTaskInput("Crow", { parent: "crow/ship/1" }, defaultArcDisplay("tasks"))).toThrow("cannot use");
});

test("@core the page opens only criteria the store can list, and names the ones it cannot open", () => {
    const listed = Object.keys(arcListOptionTypes.list_tasks);
    expect(FILTER_KEYS.filter((key) => !listed.includes(key))).toEqual([]);
    expect(listed.filter((key) => !FILTER_KEYS.includes(key)).sort())
        .toEqual(["cursor", "includeArchived", "kind", "limit", "order", "parent"]);
});

test("each page restores its display on a fresh mount, separate from a saved view", () => {
    const values = new Map<string, string>();
    const storage = {
        getItem: (key: string) => values.get(key) ?? null,
        setItem: (key: string, value: string) => { values.set(key, value); },
    };
    Object.defineProperty(globalThis, "window", { configurable: true, value: { localStorage: storage } });
    let change: ((value: ArcDisplaySettings) => void) | undefined;
    function Probe({ page, saved }: { page: ArcPageName; saved?: ArcDisplaySettings }) {
        const [display, setDisplay] = useArcDisplay(page, saved);
        change = setDisplay;
        return createElement("span", null, JSON.stringify(display));
    }
    for (const page of ["tasks", "projects", "todos"] as const) {
        renderToStaticMarkup(createElement(Probe, { page }));
        const next = { ...defaultArcDisplay(page), groupBy: "place" as const };
        change!(next);
        const mountedAgain = renderToStaticMarkup(createElement(Probe, { page }));
        expect(mountedAgain).toContain("&quot;groupBy&quot;:&quot;place&quot;");
        expect(readArcDisplay(storage, page)).toEqual(next);
    }
    const before = readArcDisplay(storage, "tasks");
    const saved = openSavedTaskView(filter()).display;
    const savedMount = renderToStaticMarkup(createElement(Probe, { page: "tasks", saved }));
    expect(savedMount).toContain("&quot;groupBy&quot;:&quot;project&quot;");
    change!({ ...saved, layout: "list" });
    expect(readArcDisplay(storage, "tasks")).toEqual(before);
    const normalMount = renderToStaticMarkup(createElement(Probe, { page: "tasks" }));
    expect(normalMount).toContain("&quot;groupBy&quot;:&quot;place&quot;");
});
