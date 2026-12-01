import { expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";

import { ArcDesktopProvider } from "../../clients/ui/src/pages/arc/ArcDesktop.tsx";
import { ArcProjectsPage } from "../../clients/ui/src/pages/arc/ProjectsPage.tsx";
import { ArcTodosPage } from "../../clients/ui/src/pages/arc/TodosPage.tsx";
import { defaultArcDisplay } from "../../clients/ui/src/pages/arc/helpers.ts";
import { arcDate } from "../../clients/ui/src/pages/arc/ArcList.tsx";
import { mapArcProjectCard, mapArcTaskRow } from "../../clients/ui/src/pages/arc/arc-source-map.ts";
import type { ArcTaskSummary } from "../../packages/arc/src/types.ts";

const onDisplayChange = () => {};

test("project calendar dates and task timestamps retain their local meaning", () => {
    const previous = process.env.TZ;
    try {
        for (const zone of ["America/Los_Angeles", "Pacific/Auckland"]) {
            process.env.TZ = zone;
            const timestamp = "2026-12-01T00:00:00.000Z";
            const project = mapArcProjectCard({ key: 1, place: "ship", name: "Charts", brief: "", status: "planned", targetDate: "2026-12-01", createdAt: timestamp, updatedAt: timestamp, archivedAt: null });
            expect(arcDate(project.targetAt)).toBe(new Date(2026, 11, 1).toLocaleDateString());
            const task = mapArcTaskRow({ id: "crow/ship/1", shortId: "ship-1", title: "Chart", status: "ready", place: "ship", dueAt: timestamp, createdAt: timestamp, updatedAt: timestamp } as ArcTaskSummary);
            expect(task.dueAt).toBe(Date.parse(timestamp));
            expect(new Date(task.dueAt!).toLocaleDateString()).toBe(new Date(timestamp).toLocaleDateString());
        }
    } finally {
        if (previous === undefined) delete process.env.TZ;
        else process.env.TZ = previous;
    }
});

test("desktop todo and project filters use the shared picker while web keeps native selects", () => {
    const todos = <ArcTodosPage rows={{ state: "ready", value: [] }} display={defaultArcDisplay("todos")} onDisplayChange={onDisplayChange} />;
    const projects = <ArcProjectsPage rows={{ state: "ready", value: [] }} display={{ ...defaultArcDisplay("projects"), layout: "list" }} onDisplayChange={onDisplayChange} />;
    for (const view of [todos, projects]) {
        const desktop = renderToStaticMarkup(<ArcDesktopProvider>{view}</ArcDesktopProvider>);
        const web = renderToStaticMarkup(view);
        expect(desktop).toContain('class="ghost-btn arc-picker-trigger"');
        expect(desktop).toContain('aria-label="Stored on"');
        expect(desktop).not.toContain("<select");
        expect(web).toContain('<select aria-label="Stored on"');
    }
});

test("desktop list empty, loading and error states retain their labels", () => {
    for (const [rows, text, role] of [
        [{ state: "ready", value: [] } as const, "No todos to show.", null],
        [{ state: "unknown" } as const, "Todos not loaded.", "status"],
        [{ state: "failed", reason: "Lost the chart" } as const, "Lost the chart", "alert"],
    ] as const) {
        const html = renderToStaticMarkup(<ArcDesktopProvider><ArcTodosPage rows={rows} display={defaultArcDisplay("todos")} onDisplayChange={onDisplayChange} /></ArcDesktopProvider>);
        expect(html).toContain(text);
        if (role) expect(html).toContain(`role="${role}"`);
    }
});
