import { expect, test } from "bun:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

import type { ArcBoardBinding } from "../../clients/ui/src/pages/arc/ArcBoard.tsx";
import type { ArcBoardController } from "../../clients/ui/src/pages/arc/board-controller.ts";
import type { ArcPageController } from "../../clients/ui/src/pages/arc/page-controller.ts";
import type { ArcTaskListOptions } from "../../clients/ui/src/pages/arc/TaskFilters.tsx";
import { ArcDisplay } from "../../clients/ui/src/pages/arc/ArcDisplay.tsx";
import { ArcList } from "../../clients/ui/src/pages/arc/ArcList.tsx";
import { ArcProjectsPage } from "../../clients/ui/src/pages/arc/ProjectsPage.tsx";
import { ArcTaskPage } from "../../clients/ui/src/pages/arc/TaskPage.tsx";
import { ArcTasksPage } from "../../clients/ui/src/pages/arc/TasksPage.tsx";
import { ArcTodosPage } from "../../clients/ui/src/pages/arc/TodosPage.tsx";
import { defaultArcDisplay } from "../../clients/ui/src/pages/arc/helpers.ts";
import type { ArcData, ArcProjectCard, ArcTaskPageData, ArcTaskRow, ArcTodoRow } from "../../clients/ui/src/pages/arc/types.ts";

const now = Date.UTC(2026, 10, 29);
const noop = () => {};
const ready = <T>(value: T): ArcData<T> => ({ state: "ready", value });
const task: ArcTaskRow = {
    id: "crow/ship/12", shortId: "ship-12", title: "Chart the crow's voyage",
    status: "Ready", place: "Crow's ship", project: "Treasure map", priority: 2,
    topic: "Navigation", assignee: "Captain Crow", sessions: ready([{ id: "sail-1", title: "Sail at dawn" }]),
    commentKinds: ready(["Logbook"]), stale: ready(false), hasFiles: ready(true), createdByMe: ready(true),
    createdAt: now - 2 * 86400000, updatedAt: now,
};
const detail: ArcTaskPageData = {
    task, body: "# Crow's map\nFollow the stars.", bodyVersion: 1,
    dependencies: ready([{ id: "crow/ship/11", shortId: "ship-11", title: "Raise the anchor", status: "Done" }]),
    activity: ready(["Crow set sail"]),
};
const project: ArcProjectCard = {
    id: "crow/ship/20", title: "Treasure map", status: "In progress", place: "Crow's ship",
    summary: "Find the hidden cove", progress: ready({ doneTasks: 2, totalTasks: 5 }),
    targetAt: Date.UTC(2026, 11, 5), createdAt: now, updatedAt: now,
};
const todo: ArcTodoRow = {
    id: "crow/ship/30", title: "Polish the spyglass", status: "Open", place: "Crow's ship",
    done: false, priority: 3, createdAt: now - 86400000, updatedAt: now,
};
const doneTodo: ArcTodoRow = { ...todo, id: "crow/ship/31", title: "Feed the parrot", done: true };

function board<Item>(key: string, count: number, items: Item[]): ArcBoardBinding<string, Item, ArcTaskListOptions, string> {
    const page = {
        getState: () => ({ query: key, cursor: null, page: { items, nextCursor: null }, pageCursor: null, backCount: 0, loading: false, stale: false, error: null }),
        subscribe: () => () => {},
    } as unknown as ArcPageController<Item, string>;
    const controller = {
        getState: () => ({ columns: [{ key, count, controller: page }], nextCursor: null, anchor: null, loaded: true, loading: false, stale: false, error: null }),
        subscribe: () => () => {},
    } as unknown as ArcBoardController<string, Item, ArcTaskListOptions, string>;
    return { controller, groupKey: (value) => value, groupLabel: (value) => value };
}

function element(html: string, pattern: RegExp): string {
    const match = html.match(pattern);
    expect(match).not.toBeNull();
    return match![0];
}

test("shared task pages retain native controls outside the desktop route", () => {
    const html = renderToStaticMarkup(createElement(ArcTasksPage, {
        rows: ready([{ ...task, status: "ready" }]),
        display: defaultArcDisplay("tasks"),
        sessionUnavailable: true,
        onDisplayChange: noop,
        onOpenTask: noop,
    }));
    expect(html).toMatch(/<select aria-label="Status"/);
    expect(html).toMatch(/<select aria-label="Session" disabled=""/);
    expect(html).toContain('class="arc-status" title="Ready" aria-label="Ready"');
    expect(html).not.toContain('class="arc-task-status"');
});

test("@core tasks render fixture fields without applying page-local queries", () => {
    const html = renderToStaticMarkup(createElement(ArcTasksPage, {
        rows: ready([task, { ...task, id: "crow/ship/13", title: "Bury the chest", status: "Done" }]),
        display: defaultArcDisplay("tasks"), onDisplayChange: noop, onOpenTask: noop,
        filterChoices: { sessions: [{ id: "sail-1", title: "Sail at dawn" }] }, now,
    }));
    expect(html).toContain('<h1>Tasks</h1>');
    expect(html).toContain('data-layout="list"');
    expect(html).toMatch(/<details[^>]*open=""[^>]*><summary>Tasks<\/summary>/);
    expect(html).toContain("Bury the chest");
    expect(html.indexOf("Chart the crow")).toBeLessThan(html.indexOf("Bury the chest"));
    expect(element(html, /<input[^>]*aria-label="Search tasks"[^>]*>/)).not.toContain('disabled=""');
    const row = element(html, /<button[^>]*data-arc-task="crow\/ship\/12"[\s\S]*?<\/button>/);
    for (const value of ["Chart the crow&#x27;s voyage", "ship-12", "P2", "Treasure map", "Navigation", "Captain Crow", "Sail at dawn", "Crow&#x27;s ship", "2d"]) expect(row).toContain(value);
    for (const label of ["Search tasks", "Stored on", "Project", "Status", "Priority", "Assignee", "Comment kind", "Session", "Topic"]) expect(html).toContain(label);
    expect(html).toContain('<option value="sail-1">Sail at dawn</option>');
    expect(html).toMatch(/aria-pressed="false"[^>]*>Open only/);
    expect(html).toMatch(/<button[^>]*disabled=""[^>]*>New task<\/button>/);
    expect(html).toMatch(/<button[^>]*>Save<\/button>/);
});

test("@core unset priorities do not render badges in fixture rows or details", () => {
    for (const priority of [0, 1, 2, 3, 4]) {
        const badge = `<span class="badge">P${priority}</span>`;
        const taskRow = { ...task, priority };
        const tasks = renderToStaticMarkup(createElement(ArcTasksPage, {
            rows: ready([taskRow]), display: defaultArcDisplay("tasks"), onDisplayChange: noop, onOpenTask: noop,
        }));
        const todos = renderToStaticMarkup(createElement(ArcTodosPage, {
            rows: ready([{ ...todo, priority }]), display: { ...defaultArcDisplay("todos"), properties: ["priority"] }, onDisplayChange: noop,
        }));
        const taskDetail = renderToStaticMarkup(createElement(ArcTaskPage, { data: { ...detail, task: taskRow } }));
        for (const html of [tasks, todos, taskDetail]) {
            if (priority === 0) expect(html).not.toContain(badge);
            else expect(html).toContain(badge);
        }
    }
});

test("task row properties and layout follow display props", () => {
    const html = renderToStaticMarkup(createElement(ArcTasksPage<string, string>, {
        rows: ready([task]), display: { ...defaultArcDisplay("tasks"), layout: "board", groupBy: "project", properties: [] },
        board: board("Treasure map", 37, [task]), onDisplayChange: noop, onOpenTask: noop, now,
    }));
    expect(html).toContain('data-layout="board"');
    expect(html).toContain('Treasure map <span>37</span>');
    const row = element(html, /<button[^>]*data-arc-task="crow\/ship\/12"[\s\S]*?<\/button>/);
    expect(row).toContain("Chart the crow");
    for (const value of ["ship-12", "P2", "Treasure map", "Navigation", "Captain Crow", "Sail at dawn", "Crow&#x27;s ship", "2d"]) expect(row).not.toContain(value);
});

test("@core board cards use the same task properties as list rows", () => {
    const settings = defaultArcDisplay("tasks");
    const list = renderToStaticMarkup(createElement(ArcTasksPage, {
        rows: ready([task]), display: settings, onDisplayChange: noop, onOpenTask: noop, now,
    }));
    const boardView = renderToStaticMarkup(createElement(ArcTasksPage<string, string>, {
        rows: ready([task]), display: { ...settings, layout: "board" },
        board: board("ready", 1, [task]), onDisplayChange: noop, onOpenTask: noop, now,
    }));
    for (const field of ["ship-12", "P2", "Treasure map", "Navigation", "Captain Crow", "Sail at dawn"]) {
        expect(list).toContain(field);
        expect(boardView).toContain(field);
    }
});

test("task detail shows plain body, chips, dependencies and sessions", () => {
    const html = renderToStaticMarkup(createElement(ArcTaskPage, { data: detail }));
    for (const value of ["ship-12", "Chart the crow", "Ready", "P2", "Treasure map", "Crow&#x27;s ship", "# Crow&#x27;s map", "Follow the stars.", "ship-11", "Raise the anchor", "Sail at dawn"]) expect(html).toContain(value);
    expect(html).toContain('role="tab" aria-selected="true">Task');
    expect(html).toContain('role="tab" aria-selected="false">Activity');
    expect(html).toContain('aria-pressed="false">Preview');
    expect(html).toMatch(/<textarea[^>]*readOnly=""/);
    expect(html).toMatch(/<button[^>]*disabled=""[^>]*>[\s\S]*?ship-11[\s\S]*?Raise the anchor<\/button>/);
    expect(html).toMatch(/<button[^>]*disabled=""[^>]*>Sail at dawn<\/button>/);
    const wired = renderToStaticMarkup(createElement(ArcTaskPage, { data: detail, onSaveBody: async (body, bodyVersion) => ({ body, bodyVersion }), onOpenTask: noop, onOpenSession: noop }));
    expect(wired).not.toContain('readOnly=""');
    expect(wired).toMatch(/<button[^>]*disabled=""[^>]*>Save<\/button>/);
});

test("projects show fixture card fields without page-local grouping", () => {
    const html = renderToStaticMarkup(createElement(ArcProjectsPage<string, ArcTaskListOptions, string>, { rows: ready([project]), board: board("in_progress", 37, [project]), display: defaultArcDisplay("projects"), onDisplayChange: noop }));
    expect(html).toContain('data-layout="board"');
    expect(html).toContain('In progress <span>37</span>');
    expect(html).toContain('data-arc-project="crow/ship/20"');
    for (const value of ["Treasure map", "Find the hidden cove", "2/5", new Date(project.targetAt!).toLocaleDateString(), "Crow&#x27;s ship"]) expect(html).toContain(value);
    expect(html).toContain('aria-label="Treasure map progress" value="2" max="5"');
    expect(html).toMatch(/<button[^>]*disabled=""[^>]*>New project<\/button>/);
    expect(html).toContain('aria-label="Search projects"');
    const hidden = renderToStaticMarkup(createElement(ArcProjectsPage, { rows: ready([project]), display: { ...defaultArcDisplay("projects"), layout: "list", properties: [] }, onDisplayChange: noop }));
    expect(hidden).toContain('data-layout="list"');
    const card = element(hidden, /<article[^>]*data-arc-project=[\s\S]*?<\/article>/);
    for (const value of ["Find the hidden cove", "2/5", "Target", "Crow&#x27;s ship"]) expect(card).not.toContain(value);
});

test("@core project boards label the default status groups", () => {
    for (const [key, label] of [["planned", "Planned"], ["in_progress", "In progress"], ["completed", "Completed"]]) {
        const html = renderToStaticMarkup(createElement(ArcProjectsPage<string, ArcTaskListOptions, string>, {
            rows: ready([project]),
            board: board(key!, 1, [project]),
            display: { ...defaultArcDisplay("projects"), properties: [] },
            onDisplayChange: noop,
        }));
        expect(html).toContain(`${label} <span>1</span>`);
        expect(html).toContain(project.title);
        expect(html).not.toContain(project.summary);
        expect(html).not.toContain('class="arc-progress"');
    }
});

test("todos show fixture rows without page-local grouping", () => {
    const html = renderToStaticMarkup(createElement(ArcTodosPage, { rows: ready([todo, doneTodo]), display: defaultArcDisplay("todos"), onDisplayChange: noop, now }));
    expect(html).toContain('data-layout="list"');
    expect(html).toMatch(/<details[^>]*open=""[^>]*><summary>Todos<\/summary>/);
    expect(html).toContain("Polish the spyglass");
    expect(html).toContain("Feed the parrot");
    expect(html).toMatch(/<input[^>]*aria-label="Add a todo"[^>]*disabled=""/);
    expect(html).toMatch(/<input[^>]*aria-label="Complete Feed the parrot"[^>]*disabled=""[^>]*checked=""/);
    const shown = renderToStaticMarkup(createElement(ArcTodosPage, { rows: ready([todo]), display: { ...defaultArcDisplay("todos"), properties: ["priority", "age"] }, onDisplayChange: noop, onAdd: noop, onToggle: noop, now }));
    const row = element(shown, /<div[^>]*data-arc-todo="crow\/ship\/30"[\s\S]*?<\/div>/);
    expect(row).toContain("P3");
    expect(row).toContain("1d");
    expect(row).not.toContain("Crow&#x27;s ship");
    expect(element(shown, /<input[^>]*aria-label="Add a todo"[^>]*>/)).not.toContain('disabled=""');
    expect(element(shown, /<input[^>]*aria-label="Complete Polish the spyglass"[^>]*>/)).not.toContain('disabled=""');
});

test("empty pages and empty task detail show their empty states", () => {
    expect(renderToStaticMarkup(createElement(ArcTasksPage, { rows: ready([]), display: defaultArcDisplay("tasks"), onDisplayChange: noop, onOpenTask: noop }))).toContain("No tasks to show.");
    expect(renderToStaticMarkup(createElement(ArcProjectsPage, { rows: ready([]), display: { ...defaultArcDisplay("projects"), layout: "list" }, onDisplayChange: noop }))).toContain("No projects to show.");
    expect(renderToStaticMarkup(createElement(ArcTodosPage, { rows: ready([]), display: defaultArcDisplay("todos"), onDisplayChange: noop }))).toContain("No todos to show.");
    const html = renderToStaticMarkup(createElement(ArcTaskPage, { data: { ...detail, task: { ...task, sessions: ready([]) }, dependencies: ready([]) } }));
    expect(html).toContain("No dependencies.");
    expect(html).toContain("No sessions.");
});

test("@core unloaded, failed and empty page data are distinct", () => {
    for (const state of [{ state: "unknown" } as const, { state: "failed", reason: "offline" } as const]) {
        const tasks = renderToStaticMarkup(createElement(ArcTasksPage, { rows: state, display: defaultArcDisplay("tasks"), onDisplayChange: noop, onOpenTask: noop }));
        const projects = renderToStaticMarkup(createElement(ArcProjectsPage, { rows: state, display: defaultArcDisplay("projects"), onDisplayChange: noop }));
        const todos = renderToStaticMarkup(createElement(ArcTodosPage, { rows: state, display: defaultArcDisplay("todos"), onDisplayChange: noop }));
        const expected = state.state === "unknown" ? "not loaded" : "could not be loaded: offline";
        for (const html of [tasks, projects, todos]) {
            expect(html).toContain(expected);
            expect(html).not.toContain("No tasks to show.");
            expect(html).not.toContain("No projects to show.");
            expect(html).not.toContain("No todos to show.");
            expect(html).toContain('disabled=""');
        }
    }
    const html = renderToStaticMarkup(createElement(ArcTasksPage, {
        rows: ready([task]), display: defaultArcDisplay("tasks"), onDisplayChange: noop, onOpenTask: noop,
        queryUnavailableReason: "Global search and filters are not available.",
    }));
    expect(element(html, /<input[^>]*aria-label="Search tasks"[^>]*>/)).not.toContain('disabled=""');
});

test("@core missing and failed task metadata are not rendered as empty values", () => {
    const unknown = { state: "unknown" } as const;
    const failed = { state: "failed", reason: "offline" } as const;
    const missing = { ...task, sessions: unknown, commentKinds: unknown, hasFiles: unknown, stale: unknown, createdByMe: unknown };
    const html = renderToStaticMarkup(createElement(ArcTasksPage, { rows: ready([missing]), display: defaultArcDisplay("tasks"), onDisplayChange: noop, onOpenTask: noop }));
    for (const text of ["Sessions not loaded.", "Comment kinds not loaded.", "Files not loaded.", "Stale status not loaded.", "Creator not loaded."]) expect(html).toContain(text);
    expect(html).not.toContain("No sessions.");
    const failedRow = { ...task, commentKinds: failed, hasFiles: failed };
    const failedHtml = renderToStaticMarkup(createElement(ArcTasksPage, { rows: ready([failedRow]), display: defaultArcDisplay("tasks"), onDisplayChange: noop, onOpenTask: noop }));
    expect(failedHtml).toContain("Comment kinds could not be loaded: offline");
    expect(failedHtml).toContain("Files could not be loaded: offline");
    const detailHtml = renderToStaticMarkup(createElement(ArcTaskPage, { data: { ...detail, task: { ...task, sessions: failed }, dependencies: unknown, activity: failed } }));
    expect(detailHtml).toContain("Sessions could not be loaded: offline");
    expect(detailHtml).toContain("Dependencies not loaded.");
    expect(detailHtml).toContain("Activity could not be loaded: offline");
    expect(detailHtml).not.toContain("No dependencies.");
    expect(detailHtml).not.toContain("No activity to show.");

    const empty = renderToStaticMarkup(createElement(ArcTaskPage, { data: { ...detail, task: { ...task, sessions: ready([]) }, dependencies: ready([]), activity: ready([]) } }));
    expect(empty).toContain("No sessions.");
    expect(empty).toContain("No dependencies.");
    expect(empty).toContain("No activity to show.");
});

test("@core project progress distinguishes missing, failed and an actual zero total", () => {
    const render = (progress: ArcProjectCard["progress"]) => renderToStaticMarkup(createElement(ArcProjectsPage, { rows: ready([{ ...project, progress }]), display: { ...defaultArcDisplay("projects"), layout: "list" }, onDisplayChange: noop }));
    const missing = render({ state: "unknown" });
    expect(missing).toContain("Progress not loaded.");
    expect(missing).not.toContain("0/0");
    const failed = render({ state: "failed", reason: "offline" });
    expect(failed).toContain("Progress could not be loaded: offline");
    expect(failed).not.toContain("0/0");
    expect(render(ready({ doneTasks: 0, totalTasks: 0 }))).toContain("0/0");
});

test("shared list renders both layouts and respects collapsed groups", () => {
    for (const layout of ["list", "board"] as const) {
        const html = renderToStaticMarkup(createElement(ArcList<ArcTaskRow>, { groups: [{ name: "Ready", items: [task] }, { name: "Done", items: [] }], layout, collapsed: ["Done"], renderItem: (item) => item.title }));
        expect(html).toContain(`data-layout="${layout}"`);
        expect(html).toMatch(/<details[^>]*open=""[^>]*><summary>Ready<\/summary>/);
        expect(html).toMatch(/<details class="arc-group"><summary>Done<\/summary>/);
        expect(html).not.toContain("<span>1</span>");
        expect(html).not.toContain("<span>0</span>");
        expect(html).toContain("Chart the crow");
    }
});

test("display trigger starts closed on each page", () => {
    for (const page of ["tasks", "projects", "todos"] as const) {
        const html = renderToStaticMarkup(createElement(ArcDisplay, { page, value: defaultArcDisplay(page), onChange: noop }));
        expect(html).toContain('aria-expanded="false"');
        expect(html).toContain('aria-haspopup="dialog"');
        expect(html).toContain(">Display</button>");
        expect(html).not.toContain('role="dialog"');
    }
});
