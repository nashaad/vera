import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { installDOM } from "../dom.ts";

import { CommandRegistry } from "../../clients/ui/src/commands/registry.ts";
import { PROJECT_ROW_DELETE, projectRowMenu } from "../../clients/ui/src/commands/project-row-menu.ts";
import {
    PROJECT_COMMANDS,
    registerSessionWindowCommands,
    type DeleteProjectRequest,
} from "../../clients/ui/src/commands/session-window-commands.ts";
import { currentToasts } from "../../clients/ui/src/overlays/toasts.ts";
import type { DesktopBridge, TrashSessionResult } from "../../clients/ui/src/protocol/bridge.ts";
import { deleteProjectBody } from "../../clients/ui/src/projects/DeleteProjectSheet.tsx";
import { clearProjectView, projectViewState, selectProjectView } from "../../clients/ui/src/projects/selection.ts";
import { resetProjects } from "../../clients/ui/src/projects/store.ts";

let restoreDOM: () => void;
beforeAll(() => { restoreDOM = installDOM(); });
afterAll(() => restoreDOM());
afterEach(() => resetProjects());

const harbor = { id: "proj-1", title: "Harbor", sessionCount: 3 };

// Every fake answers at once, so one macrotask lets the whole chain of awaits finish.
function settle(): Promise<void> {
    return new Promise((resolve) => setTimeout(resolve, 0));
}

function lastToast(): string | undefined {
    return currentToasts().at(-1)?.text;
}

function wired(bridge: Partial<DesktopBridge>) {
    const registry = new CommandRegistry();
    const requests: DeleteProjectRequest[] = [];
    const closed: string[] = [];
    const refresh = { count: 0 };
    registerSessionWindowCommands(registry, {
        navigate: () => {},
        leaveSession: () => {},
        closeSessionView: (agentId) => { closed.push(agentId); },
        parentRoute: () => undefined,
        bridge: () => bridge as DesktopBridge,
        backgroundCommandCount: async () => ({ ok: true, count: 0 }),
        warnAboutBackgroundCommands: () => {},
        confirmDeleteSession: () => {},
        confirmDeleteProject: (request) => { requests.push(request); },
        sessionWorking: () => false,
        refreshSessions: () => { refresh.count += 1; },
    });
    return { registry, requests, closed, refresh };
}

test("@core the project row menu offers Delete Project… after a separator", () => {
    const menu = projectRowMenu();
    expect(menu.map((entry) => (entry.kind === "separator" ? "separator" : entry.label))).toEqual([
        "Rename…", "Change icon…", "separator", "Delete Project…",
    ]);
    const last = menu.at(-1);
    expect(last?.kind === "item" ? last.command : undefined).toBe(PROJECT_ROW_DELETE);
});

test("@core deleting a project asks once and touches nothing before confirmation", () => {
    const calls: string[] = [];
    const { registry, requests } = wired({
        projects: async () => { calls.push("projects"); return { ok: true, value: { deleted: true, sessions: [] } }; },
        trashSession: async () => { calls.push("trash"); return { status: "trashed" }; },
    });
    expect(registry.execute(PROJECT_COMMANDS.delete, harbor)).toBe(true);
    expect(requests.map((request) => request.target)).toEqual([harbor]);
    expect(calls).toEqual([]);
});

test("@core confirming moves each session to the Trash in order and reports the one that failed", async () => {
    const projectCalls: Array<[string, unknown]> = [];
    const trashCalls: Array<[string, boolean | undefined]> = [];
    const answers: Record<string, TrashSessionResult> = {
        a: { status: "trashed" },
        b: { status: "rejected", reason: "not_found" },
        c: { status: "rejected", reason: "failed" },
    };
    const { registry, requests, closed, refresh } = wired({
        projects: async (name, payload) => {
            projectCalls.push([name, payload]);
            return { ok: true, value: { deleted: true, sessions: ["a", "b", "c"] } };
        },
        trashSession: async (agentId, force) => {
            trashCalls.push([agentId, force]);
            return answers[agentId] ?? { status: "trashed" };
        },
    });
    registry.execute(PROJECT_COMMANDS.delete, harbor);
    requests[0]?.confirm();
    await settle();
    expect(projectCalls).toEqual([["delete", { id: "proj-1" }]]);
    expect(trashCalls).toEqual([["a", true], ["b", true], ["c", true]]);
    expect(closed).toEqual(["a", "b"]);
    expect(refresh.count).toBe(1);
    expect(lastToast()).toBe("Project deleted. 1 session could not be moved to the Trash.");
});

test("@core a project whose sessions all move to the Trash says so", async () => {
    const { registry, requests } = wired({
        projects: async () => ({ ok: true, value: { deleted: true, sessions: ["a"] } }),
        trashSession: async () => ({ status: "trashed" }),
    });
    registry.execute(PROJECT_COMMANDS.delete, harbor);
    requests[0]?.confirm();
    await settle();
    expect(lastToast()).toBe("Project deleted");
});

test("@core a refused project delete touches no session", async () => {
    const trashed: string[] = [];
    const { registry, requests } = wired({
        projects: async () => ({ ok: false, reason: "not_found" }),
        trashSession: async (agentId) => { trashed.push(agentId); return { status: "trashed" }; },
    });
    registry.execute(PROJECT_COMMANDS.delete, harbor);
    requests[0]?.confirm();
    await settle();
    expect(trashed).toEqual([]);
    expect(lastToast()).toBe("The project could not be deleted.");
});

test("@core a bridge without the projects request touches no session", async () => {
    const trashed: string[] = [];
    const { registry, requests } = wired({
        trashSession: async (agentId) => { trashed.push(agentId); return { status: "trashed" }; },
    });
    registry.execute(PROJECT_COMMANDS.delete, harbor);
    requests[0]?.confirm();
    await settle();
    expect(trashed).toEqual([]);
    expect(lastToast()).toBe("The project could not be deleted.");
});

test("@core a project delete with a missing id or a negative count does nothing", () => {
    const { registry, requests } = wired({});
    registry.execute(PROJECT_COMMANDS.delete, { title: "Harbor", sessionCount: 3 });
    registry.execute(PROJECT_COMMANDS.delete, { id: "", title: "Harbor", sessionCount: 3 });
    registry.execute(PROJECT_COMMANDS.delete, { id: "proj-1", title: "Harbor", sessionCount: -1 });
    expect(requests).toEqual([]);
});

test("@core the project delete body counts its sessions", () => {
    expect(deleteProjectBody(0)).toBe("Folders you added to the project are not changed.");
    expect(deleteProjectBody(1)).toBe(
        "Its session moves to the system Trash, and is stopped first if it is working. Folders you added to the project are not changed.",
    );
    expect(deleteProjectBody(3)).toBe(
        "Its 3 sessions move to the system Trash, and any that are working are stopped first. Folders you added to the project are not changed.",
    );
});

function summary(id: string, title: string) {
    return { id, title, created_at: 0, updated_at: 0, session_count: 1, coordinator_count: 1 };
}

test("@core deleting the open project closes its view and leaves another project's view open", async () => {
    const answer = { ok: true as const, value: { deleted: true, sessions: [] } };
    const first = wired({ projects: async () => answer, trashSession: async () => ({ status: "trashed" }) });
    selectProjectView(summary("proj-2", "Other"), "coordinator-2");
    first.registry.execute(PROJECT_COMMANDS.delete, harbor);
    first.requests[0]?.confirm();
    await settle();
    expect(projectViewState()?.project.id).toBe("proj-2");

    const second = wired({ projects: async () => answer, trashSession: async () => ({ status: "trashed" }) });
    selectProjectView(summary("proj-1", "Harbor"), "coordinator-1");
    second.registry.execute(PROJECT_COMMANDS.delete, harbor);
    second.requests[0]?.confirm();
    await settle();
    expect(projectViewState()).toBeUndefined();
    clearProjectView();
});
