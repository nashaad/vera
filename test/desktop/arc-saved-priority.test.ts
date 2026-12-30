import { expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

import { openArcStore, runArcOperation } from "../../packages/arc/src/index.ts";
import { createArcSource } from "../../clients/ui/src/pages/arc/arc-source.ts";
import { defaultArcDisplay } from "../../clients/ui/src/pages/arc/helpers.ts";
import { openSavedTaskView, savedTaskInput } from "../../clients/ui/src/pages/arc/saved-task-view.ts";
import { ArcDesktopProvider } from "../../clients/ui/src/pages/arc/ArcDesktop.tsx";
import { ArcTasksPage } from "../../clients/ui/src/pages/arc/TasksPage.tsx";
import type { ArcTaskListOptions } from "../../clients/ui/src/pages/arc/TaskFilters.tsx";
import type { DesktopBridge } from "../../clients/ui/src/protocol/bridge.ts";

for (const priority of [0, 2]) {
    test(`@core a saved P${priority} filter reopens with the same rows and chip, and updates`, async () => {
        const dir = mkdtempSync(join(tmpdir(), "arc-saved-priority-"));
        const store = openArcStore({ path: join(dir, "store.sqlite"), account: "crow", place: "ship" });
        const ports = { store: () => store, identity: () => ({ account: "crow", place: "ship" }) };
        const arc = async (name: string, params: unknown) => {
            const result = runArcOperation(ports, name, params);
            return result !== null && typeof result === "object" && "code" in result
                ? { ok: false, ...result } : { ok: true, result };
        };
        const source = createArcSource({ arc: arc as DesktopBridge["arc"] });
        const titles = async (query: ArcTaskListOptions) => {
            const page = await source.loadTasks({ query, cursor: null, limit: 10, signal: new AbortController().signal });
            return page.items.map(item => item.title);
        };
        try {
            store.createTask({ title: "Chart the reef", priority });
            store.createTask({ title: "Mend the sail", priority: 4 });
            store.createTask({ title: "Patch the hull", priority: 1 });
            store.createTask({ title: "Sink the raft", priority, status: "done" });
            const filter = { priority, openOnly: true };
            const display = defaultArcDisplay("tasks");
            const created = await source.createSavedFilter(savedTaskInput("Reef", filter, display));

            const opened = openSavedTaskView((await source.getSavedFilter(created.id))!);
            expect(opened.filter).toEqual(filter);
            expect(await titles(opened.filter)).toEqual(["Chart the reef"]);
            const tasksPage = createElement(ArcTasksPage, {
                rows: { state: "unknown" }, display: opened.display, initialFilter: opened.filter,
                onDisplayChange: () => {}, onOpenTask: () => {},
            });
            const markup = renderToStaticMarkup(createElement(ArcDesktopProvider, null, tasksPage));
            expect(markup).toContain(`aria-label="Remove filter Priority · ${priority === 0 ? "No priority" : "P2"}"`);

            await source.updateSavedFilter(created.id, savedTaskInput("Reef", { priority: 4 }, display));
            const updated = openSavedTaskView((await source.getSavedFilter(created.id))!);
            expect(await titles(updated.filter)).toEqual(["Mend the sail"]);
        } finally {
            store.close();
            rmSync(dir, { recursive: true, force: true });
        }
    });
}
