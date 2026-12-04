import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { Window } from "happy-dom";
import { renderToStaticMarkup } from "react-dom/server";

import { DesktopTaskTable } from "../../clients/ui/src/pages/arc/DesktopTaskTable.tsx";
import { ArcDesktopProvider } from "../../clients/ui/src/pages/arc/ArcDesktop.tsx";
import type { ArcBoardController } from "../../clients/ui/src/pages/arc/board-controller.ts";
import type { ArcPageController } from "../../clients/ui/src/pages/arc/page-controller.ts";
import { defaultArcDisplay } from "../../clients/ui/src/pages/arc/helpers.ts";
import { ArcTasksPage } from "../../clients/ui/src/pages/arc/TasksPage.tsx";
import { ArcProjectsPage } from "../../clients/ui/src/pages/arc/ProjectsPage.tsx";
import { ArcTodosPage } from "../../clients/ui/src/pages/arc/TodosPage.tsx";
import { DEFAULT_ARC_TASK_FILTER, type ArcTaskListOptions } from "../../clients/ui/src/pages/arc/TaskFilters.tsx";
import type { ArcGroupBy, ArcTaskRow } from "../../clients/ui/src/pages/arc/types.ts";
import { themeFile } from "../../clients/ui/src/theme/apply.ts";
import { THEME_NAMES } from "../../clients/ui/src/theme/tokens.ts";

const title = "Chart " + "x".repeat(994);
const task: ArcTaskRow = {
    id: "crow/ship/1", shortId: "ship-1", title, status: "in_progress", priority: 1,
    project: "Maps", epic: "Coast", topic: "north", assignee: "Crow", place: "ship",
    createdAt: 0, updatedAt: 0, sessions: { state: "unknown" }, commentKinds: { state: "unknown" },
    stale: { state: "unknown" }, hasFiles: { state: "unknown" }, createdByMe: { state: "unknown" },
};

test("@core task list keeps equally named epics in separate groups", () => {
    const document = new Window().document;
    const rows = [{ ...task, epicKey: 1 }, { ...task, id: "crow/ship/2", epicKey: 2 }];
    document.body.innerHTML = renderToStaticMarkup(<DesktopTaskTable rows={rows} display={{ ...defaultArcDisplay("tasks"), groupBy: "epic" }}
        now={0} selected="" inspecting={false} closeInspector={() => {}} showSessions openTask={() => {}} />);
    const groups = Array.from(document.querySelectorAll("tbody"));
    expect(groups.map((group) => group.querySelector(".arc-section-toggle")?.textContent)).toEqual(["Coast1", "Coast1"]);
    expect(groups.map((group) => group.querySelector("[data-arc-task]")?.getAttribute("data-arc-task"))).toEqual(rows.map((row) => row.id));
});

function page(layout: "board" | "list", groupBy: ArcGroupBy, desktop: boolean) {
    const display = { ...defaultArcDisplay("tasks"), layout, groupBy, properties: ["id", "priority", "project", "topic", "assignee", "place", "age"] as const };
    const column = { getState: () => ({ query: "", cursor: null, page: { items: [task], nextCursor: null }, pageCursor: null, backCount: 0, loading: false, stale: false, error: null }), subscribe: () => () => {} } as unknown as ArcPageController<ArcTaskRow, string>;
    const controller = { getState: () => ({ columns: [{ key: "ready", count: 1, controller: column }], nextCursor: null, anchor: null, loaded: true, loading: false, stale: false, error: null }), subscribe: () => () => {} } as unknown as ArcBoardController<string, ArcTaskRow, ArcTaskListOptions, string>;
    const board = layout === "board" ? { controller, groupKey: (key: string) => key, groupLabel: (key: string) => key } : undefined;
    const view = <ArcTasksPage rows={{ state: "ready", value: [task] }} initialFilter={DEFAULT_ARC_TASK_FILTER} display={display} board={board} onDisplayChange={() => {}} onOpenTask={() => {}} now={0} />;
    const document = new Window().document;
    document.body.innerHTML = renderToStaticMarkup(desktop ? <ArcDesktopProvider>{view}</ArcDesktopProvider> : view);
    return document;
}

test("desktop board cards place status and ID above the full title and visible fields below", () => {
    for (const groupBy of ["status", "project", "epic"] as const) {
        const document = page("board", groupBy, true);
        const card = document.querySelector<HTMLButtonElement>(".arc-task-row")!;
        const [header, titleNode, metadata] = Array.from(card.children);
        expect(header?.querySelector(".arc-status")?.getAttribute("aria-label")).toBe("In progress");
        expect(header?.textContent).toBe("ship-1");
        expect(titleNode?.textContent).toBe(title);
        expect(metadata?.textContent).toContain("P1");
        expect(metadata?.textContent).toContain("Maps");
        expect(metadata?.textContent).not.toContain("Coast");
        expect(metadata?.textContent).toContain("north");
        expect(metadata?.querySelector('[aria-label="Crow"]')?.textContent).toBe("C");
        expect(metadata?.textContent).toContain("ship");
        expect(document.querySelector('input.arc-topic-filter[aria-label="Topic"]')).not.toBeNull();
    }
});

test("task detail bounds long unbroken titles and keeps inline controls usable", () => {
    const css = readFileSync(new URL("../../clients/ui/src/styles/arc.css", import.meta.url), "utf8");
    expect(css).toMatch(/\.arc-detail\s*\{[^}]*overflow-wrap:\s*anywhere/);
    expect(css).toMatch(/\.arc-task-title-edit\s*\{[^}]*max-width:\s*100%[^}]*overflow-wrap:\s*anywhere/);
    expect(css).toMatch(/\.arc-task-inline-form input\s*\{[^}]*min-width:\s*0/);
    expect(css).toMatch(/\.arc-detail-list \.arc-detail-row > button:first-child\s*\{[^}]*min-width:\s*0/);
});

test("Arc layout bounds long project content and saved filter rows", () => {
    const css = readFileSync(new URL("../../clients/ui/src/styles/arc.css", import.meta.url), "utf8");
    expect(css).toMatch(/\.arc-project-card :is\(h3, p, \.arc-create-actions > span\)\s*\{[^}]*overflow-wrap:\s*anywhere/);
    expect(css).toMatch(/\.arc-saved-filter-row > \.nav-row\s*\{[^}]*min-width:\s*0/);
    expect(css).toMatch(/\.arc-desktop \.arc-groups\[data-layout="board"\] \.arc-task-title\s*\{[^}]*overflow-wrap:\s*anywhere/);
});

test("Arc search and quick add focus rings use every theme's focus token", () => {
    const css = readFileSync(new URL("../../clients/ui/src/styles/arc.css", import.meta.url), "utf8");
    expect(css).toMatch(/\.arc-desktop \.arc-page :is\(\.arc-search, \.arc-quick-add\):focus-within\s*\{[^}]*outline:\s*thin solid var\(--vera-focus\)/);
    expect(THEME_NAMES.length).toBeGreaterThanOrEqual(8);
    for (const name of THEME_NAMES) {
        const theme = themeFile(name);
        expect(theme.palette[theme.colors.focus]).toBeTruthy();
    }
    const tasks = page("list", "status", true);
    const search = tasks.querySelector<HTMLInputElement>('input[aria-label="Search tasks"]')!;
    search.focus();
    expect(tasks.activeElement).toBe(search);
    expect(search.closest(".search-field.arc-search")).not.toBeNull();

    const document = new Window().document;
    document.body.innerHTML = renderToStaticMarkup(<ArcDesktopProvider>
        <ArcProjectsPage rows={{ state: "ready", value: [] }} display={defaultArcDisplay("projects")} onDisplayChange={() => {}} />
        <ArcTodosPage rows={{ state: "ready", value: [] }} display={defaultArcDisplay("todos")} onDisplayChange={() => {}} onAdd={() => {}} />
    </ArcDesktopProvider>);
    const projectSearch = document.querySelector<HTMLInputElement>('input[aria-label="Search projects"]')!;
    expect(projectSearch.closest(".search-field.arc-search")).not.toBeNull();
    expect(projectSearch.classList.contains("arc-search")).toBe(false);
    const add = document.querySelector<HTMLInputElement>('input[aria-label="Add a todo"]')!;
    add.focus();
    expect(document.activeElement).toBe(add);
    expect(add.closest(".search-field.arc-quick-add")).not.toBeNull();
});

test("desktop list and web rows retain their original order", () => {
    for (const [layout, desktop] of [["list", true], ["board", false]] as const) {
        const card = page(layout, "project", desktop).querySelector<HTMLButtonElement>(".arc-task-row")!;
        expect(card.firstElementChild?.className).not.toBe("arc-task-title");
        expect(card.querySelector(".arc-task-card-meta")).toBeNull();
        expect(card.querySelector(".arc-task-title")?.textContent).toBe(title);
    }
});
