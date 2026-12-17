import { afterAll, afterEach, beforeAll, describe, expect, test } from "bun:test";
import { installDOM } from "../dom.ts";
import { resetProjects } from "../../clients/ui/src/projects/store.ts";

import { CommandRegistry } from "../../clients/ui/src/commands/registry.ts";
import { sessionRowColorMenu, sessionRowMenu } from "../../clients/ui/src/commands/session-row-menu.ts";
import {
    planSessionViewClose,
    registerSessionWindowCommands,
    SESSION_ROW_COMMANDS,
    sessionTarget,
    sessionViewPlacement,
    type DeleteSessionRequest,
} from "../../clients/ui/src/commands/session-window-commands.ts";
import { LAYOUT_COMMANDS } from "../../clients/ui/src/commands/layout-commands.ts";
import { defaultLayout } from "../../clients/ui/src/layout/model.ts";
import { SESSION_COMMANDS } from "../../clients/ui/src/commands/session-commands.ts";
import { currentToasts } from "../../clients/ui/src/overlays/toasts.ts";
import type { DesktopBridge } from "../../clients/ui/src/protocol/bridge.ts";
import type { BackgroundCommandCountResult } from "../../clients/ui/src/protocol/backgroundCommands.ts";
import { clearActiveSession, publishActiveSession } from "../../clients/ui/src/session/activeSession.ts";
import { closeSessionSheet, openedSessionSheet } from "../../clients/ui/src/session/sessionSheets.ts";
import { isPinned, toggleSessionPin } from "../../clients/ui/src/state/usePins.ts";
import type { SessionRow } from "../../clients/ui/src/protocol/sessions.ts";
import { initialWatch } from "../../clients/ui/src/session/transcript.ts";
import { chatTabs } from "../../clients/ui/src/chat/store.ts";

describe("window session commands", () => {
    let restoreDOM: () => void;
    beforeAll(() => { restoreDOM = installDOM(); });
    afterAll(() => restoreDOM());

    afterEach(() => {
        closeSessionSheet();
        clearActiveSession("crow-1");
        chatTabs.reset();
        resetProjects();
    });

    function wired(
        bridge: Partial<DesktopBridge>,
        parent?: { kind: "session"; agentId: string; title: string },
        count = 0,
        countResult?: BackgroundCommandCountResult,
        working: boolean | "unknown" = false,
    ) {
        const registry = new CommandRegistry();
        const routes: unknown[] = [];
        const warnings: Array<{ agentId: string; count: number; confirm: () => void }> = [];
        const deletions: DeleteSessionRequest[] = [];
        const closedViews: string[] = [];
        let refreshed = 0;
        registerSessionWindowCommands(registry, {
            navigate: (route) => routes.push(route),
            leaveSession: (contentId) => { closedViews.push(contentId); routes.push({ kind: "home" }); },
            closeSessionView: (contentId) => { closedViews.push(contentId); },
            parentRoute: () => parent,
            bridge: () => bridge as DesktopBridge,
            backgroundCommandCount: async (): Promise<BackgroundCommandCountResult> =>
                countResult ?? { ok: true, count },
            warnAboutBackgroundCommands: (target, warningCount, confirm) => {
                warnings.push({ agentId: target.agentId, count: warningCount, confirm });
            },
            confirmDeleteSession: (request) => deletions.push(request),
            confirmDeleteProject: () => {},
            sessionWorking: () => working === "unknown" ? undefined : working,
            refreshSessions: () => { refreshed += 1; },
        });
        publishActiveSession({
            bridge: bridge as DesktopBridge,
            agentId: "crow-1",
            contentId: "crow-1",
            pane: "main" as const,
            title: "Crow's nest",
            chat: false,
            watch: initialWatch("crow-1"),
            send: () => undefined,
            start: () => undefined,
        });
        return { registry, routes, warnings, closedViews, deletions, refreshed: () => refreshed };
    }

    function lastToast(): string | undefined {
        return currentToasts().at(-1)?.text;
    }

    test("@core they do nothing while no session page is open", () => {
        const registry = new CommandRegistry();
        const routes: unknown[] = [];
        registerSessionWindowCommands(registry, {
            navigate: (route) => routes.push(route),
            leaveSession: () => {},
            closeSessionView: () => {},
            parentRoute: () => undefined,
            bridge: () => undefined,
            backgroundCommandCount: async () => ({ ok: true, count: 0 }),
            warnAboutBackgroundCommands: () => {},
            confirmDeleteSession: () => {},
            confirmDeleteProject: () => {},
            sessionWorking: () => false,
            refreshSessions: () => {},
        });
        const before = currentToasts().length;
        for (const id of [SESSION_COMMANDS.rename, SESSION_COMMANDS.clone, SESSION_COMMANDS.close, SESSION_COMMANDS.parent]) {
            expect(registry.execute(id)).toBe(true);
        }
        expect(routes).toEqual([]);
        expect(openedSessionSheet()).toBeUndefined();
        expect(currentToasts()).toHaveLength(before);
    });

    test("rename with no name opens the sheet", () => {
        const { registry } = wired({});
        registry.execute(SESSION_COMMANDS.rename);
        expect(openedSessionSheet()).toBe("rename");
        closeSessionSheet();
        registry.execute(SESSION_COMMANDS.rename, "   ");
        expect(openedSessionSheet()).toBe("rename");
    });

    test("@core clone opens the copy and close returns home", async () => {
        const closed: string[] = [];
        const { registry, routes, closedViews } = wired({
            cloneSession: async () => ({ ok: true, agentId: "crow-2", workspace: "/nests/north", prompt: "" }),
            closeSession: async (agentId) => {
                closed.push(agentId);
                return { ok: true, retained: true };
            },
        });
        registry.execute(SESSION_COMMANDS.clone);
        await Bun.sleep(0);
        expect(routes).toEqual([{ kind: "session", agentId: "crow-2", title: "Clone of Crow's nest", workspace: "/nests/north" }]);
        expect(lastToast()).toBe("Cloned the session");
        registry.execute(SESSION_COMMANDS.close);
        await Bun.sleep(0);
        expect(closed).toEqual(["crow-1"]);
        expect(closedViews).toEqual(["crow-1"]);
        expect(routes.at(-1)).toEqual({ kind: "home" });
        expect(lastToast()).toBe("Session closed");
    });

    test("@core a deleted session is found by agent id in either pane", () => {
        const layout = defaultLayout();
        const session = (id: string, agentId: string) => ({
            id, container: "core.chat",
            session: { kind: "session" as const, agentId, title: agentId, chat: true },
        });
        const coordinator = session("tab-1", "coordinator-1");
        const thread = session("tab-2", "thread-1");
        const both = { ...layout, panes: {
            center: { tabs: [coordinator], active: coordinator.id },
            rightPane: { tabs: [thread], active: thread.id },
        } };
        const coordinatorRoute = { kind: "session" as const, agentId: "coordinator-1", title: "Plan" };
        const threadRoute = { kind: "session" as const, agentId: "thread-1", title: "Thread" };
        // The right-pane thread goes first, leaving the coordinator's page; then the coordinator goes.
        expect(planSessionViewClose(both, coordinatorRoute, "thread-1")).toEqual({ tabs: ["tab-2"], home: false });
        const afterThread = { ...both, panes: { ...both.panes, rightPane: { tabs: [], active: undefined } } };
        expect(planSessionViewClose(afterThread, coordinatorRoute, "coordinator-1")).toEqual({ tabs: ["tab-1"], home: true });
        // The coordinator goes first from its own page; the thread is still there to close.
        expect(planSessionViewClose(both, coordinatorRoute, "coordinator-1")).toEqual({ tabs: ["tab-1"], home: true });
        const afterCoordinator = { ...both, panes: { ...both.panes, center: { tabs: [], active: undefined } } };
        expect(planSessionViewClose(afterCoordinator, { kind: "home" }, "thread-1")).toEqual({ tabs: ["tab-2"], home: false });
        // An open chat's tab id is generated, so its agent id comes from the chat store.
        chatTabs.add("tab-3", { kind: "session", agentId: "chat-1", title: "Chat", folder: undefined, chat: true });
        const chat = { ...layout, panes: { ...layout.panes, center: { tabs: [{ id: "tab-3", container: "core.chat" }], active: "tab-3" } } };
        expect(planSessionViewClose(chat, { kind: "session", agentId: "chat-1", title: "Chat" }, "chat-1"))
            .toEqual({ tabs: ["tab-3"], home: true });
        // A non-chat page stays where it is; closing the last chat beside Settings does not go Home.
        expect(planSessionViewClose(both, { kind: "settings" }, "coordinator-1")).toEqual({ tabs: ["tab-1"], home: false });
    });

    test("@core an unknown session status warns before forcing", async () => {
        const attempts: boolean[] = [];
        const { registry, deletions } = wired({
            trashSession: async (_agentId, force) => {
                attempts.push(force === true);
                return { status: "trashed" };
            },
        }, undefined, 0, undefined, "unknown");
        registry.execute(SESSION_ROW_COMMANDS.delete, other);
        deletions[0]?.confirm();
        await Bun.sleep(0);
        expect(attempts).toEqual([]);
        expect(deletions.map((request) => request.busy)).toEqual([false, true]);
    });

    test("@core a closed primary view is resolved at its current placement", () => {
        const layout = defaultLayout();
        const session = { id: "crow-1", container: "core.chat" };
        const center = { ...layout, panes: { ...layout.panes, center: { tabs: [session], active: session.id } } };
        const right = { ...layout, panes: { ...layout.panes, rightPane: { tabs: [session], active: session.id } } };
        expect(sessionViewPlacement(center, "crow-1")).toBe("center");
        expect(sessionViewPlacement(right, "crow-1")).toBe("rightPane");
        expect(sessionViewPlacement(right, "other")).toBeUndefined();
    });

    test("@core uncertain background count closes without a warning", async () => {
        const closed: string[] = [];
        const { registry, warnings } = wired({
            closeSession: async (agentId) => {
                closed.push(agentId);
                return { ok: true, retained: true };
            },
        }, undefined, 0, { ok: false, reason: "ignored" });
        registry.execute(SESSION_COMMANDS.close);
        await Bun.sleep(0);
        expect(warnings).toEqual([]);
        expect(closed).toEqual(["crow-1"]);
        expect(lastToast()).toBe("Session closed");
    });

    test("@core one background command warns, and cancelling leaves the session open", async () => {
        const closed: string[] = [];
        const { registry, routes, warnings } = wired({
            closeSession: async (agentId) => {
                closed.push(agentId);
                return { ok: true, retained: true };
            },
        }, undefined, 1);
        registry.execute(SESSION_COMMANDS.close);
        await Bun.sleep(0);
        expect(warnings.map(({ agentId, count }) => ({ agentId, count }))).toEqual([{ agentId: "crow-1", count: 1 }]);
        expect(closed).toEqual([]);
        expect(routes).toEqual([]);
    });

    test("@core two background commands wait for confirmation before closing", async () => {
        const closed: string[] = [];
        const { registry, routes, warnings } = wired({
            closeSession: async (agentId) => {
                closed.push(agentId);
                return { ok: true, retained: true };
            },
        }, undefined, 2);
        registry.execute(SESSION_COMMANDS.close);
        await Bun.sleep(0);
        expect(warnings.map(({ agentId, count }) => ({ agentId, count }))).toEqual([{ agentId: "crow-1", count: 2 }]);
        expect(closed).toEqual([]);
        expect(routes).toEqual([]);
        warnings[0]?.confirm();
        await Bun.sleep(0);
        expect(closed).toEqual(["crow-1"]);
        expect(routes).toEqual([{ kind: "home" }]);
    });

    test("@core a failed background lookup closes without showing a warning", async () => {
        const closed: string[] = [];
        const { registry, warnings } = wired({
            closeSession: async (agentId) => {
                closed.push(agentId);
                return { ok: true, retained: true };
            },
        }, undefined, 0, { ok: false, reason: "unavailable" });
        registry.execute(SESSION_COMMANDS.close);
        await Bun.sleep(0);
        expect(warnings).toEqual([]);
        expect(closed).toEqual(["crow-1"]);
    });

    test("@core a refused clone or close stays on the page and says why", async () => {
        const { registry, routes } = wired({
            cloneSession: async () => ({ ok: false, reason: "The host could not copy the session" }),
            closeSession: async () => ({ ok: false, reason: "The host could not close the session" }),
        });
        registry.execute(SESSION_COMMANDS.clone);
        await Bun.sleep(0);
        expect(lastToast()).toBe("The host could not copy the session");
        registry.execute(SESSION_COMMANDS.close);
        await Bun.sleep(0);
        expect(lastToast()).toBe("The host could not close the session");
        expect(routes).toEqual([]);
    });

    test("@core parent goes to the session that started this one, or says there is none", () => {
        const none = wired({});
        none.registry.execute(SESSION_COMMANDS.parent);
        expect(none.routes).toEqual([]);
        expect(lastToast()).toBe("This session has no parent");
        clearActiveSession("crow-1");

        const parent = { kind: "session" as const, agentId: "crow-0", title: "Crow's roost" };
        const found = wired({}, parent);
        found.registry.execute(SESSION_COMMANDS.parent);
        expect(found.routes).toEqual([parent]);
    });

    const other = { agentId: "crow-9", title: "Gull rock", workspace: "/nests/south", chat: false };

    test("@core a row's rename opens that session, then its rename sheet once its page is up", () => {
        const { registry, routes } = wired({});
        registry.execute(SESSION_ROW_COMMANDS.rename, other);
        expect(routes).toEqual([{ kind: "session", agentId: "crow-9", title: "Gull rock", workspace: "/nests/south" }]);
        expect(openedSessionSheet()).toBeUndefined();
        publishActiveSession({
            bridge: {} as DesktopBridge,
            agentId: "crow-9",
            contentId: "crow-9",
            pane: "main" as const,
            title: "Gull rock",
            chat: false,
            watch: initialWatch("crow-9"),
            send: () => undefined,
            start: () => undefined,
        });
        expect(openedSessionSheet()).toBe("rename");
        clearActiveSession("crow-9");
    });

    test("a row's rename on the open session opens the sheet in place", () => {
        const { registry, routes } = wired({});
        registry.execute(SESSION_ROW_COMMANDS.rename, { ...other, agentId: "crow-1" });
        expect(routes).toEqual([]);
        expect(openedSessionSheet()).toBe("rename");
    });

    test("@core a row's Open Files Pane opens the session and shows the Files view", () => {
        const { registry, routes } = wired({});
        const activated: unknown[] = [];
        registry.register({ id: LAYOUT_COMMANDS.containerActivate, title: "Activate", needsArgs: true, run: (args) => activated.push(args) });
        registry.execute(SESSION_ROW_COMMANDS.openFiles, other);
        expect(routes).toHaveLength(1);
        expect(activated).toEqual([{ container: "core.files" }]);
    });

    test("@core a row's close checks its own target and waits for confirmation", async () => {
        const closed: string[] = [];
        const { registry, routes, warnings } = wired({
            closeSession: async (agentId) => {
                closed.push(agentId);
                return { ok: true, retained: true };
            },
        }, undefined, 1);
        registry.execute(SESSION_ROW_COMMANDS.close, other);
        await Bun.sleep(0);
        expect(warnings.map(({ agentId, count }) => ({ agentId, count }))).toEqual([{ agentId: "crow-9", count: 1 }]);
        expect(closed).toEqual([]);
        warnings[0]?.confirm();
        await Bun.sleep(0);
        expect(closed).toEqual(["crow-9"]);
        expect(routes).toEqual([]);
    });

    test("@core a row's close stays on the open page, and a row's clone opens the copy", async () => {
        const closed: string[] = [];
        const { registry, routes } = wired({
            cloneSession: async () => ({ ok: true, agentId: "crow-10", workspace: "/nests/south", prompt: "" }),
            closeSession: async (agentId) => {
                closed.push(agentId);
                return { ok: true, retained: true };
            },
        });
        registry.execute(SESSION_ROW_COMMANDS.close, other);
        await Bun.sleep(0);
        expect(closed).toEqual(["crow-9"]);
        expect(routes).toEqual([]);
        expect(lastToast()).toBe("Session closed");
        registry.execute(SESSION_ROW_COMMANDS.clone, other);
        await Bun.sleep(0);
        expect(routes).toEqual([{ kind: "session", agentId: "crow-10", title: "Clone of Gull rock", workspace: "/nests/south" }]);
    });

    test("a row's pin toggles", () => {
        const { registry } = wired({});
        expect(isPinned("crow-9")).toBe(false);
        registry.execute(SESSION_ROW_COMMANDS.togglePin, other);
        expect(isPinned("crow-9")).toBe(true);
        toggleSessionPin("crow-9");
        expect(isPinned("crow-9")).toBe(false);
    });

    test("@core archive saves through the host without navigating or clearing a pin", async () => {
        const requests: unknown[] = [];
        const { registry, routes } = wired({
            setSessionArchived: async (agentId, archived) => {
                requests.push({ agentId, archived });
                return { ok: true };
            },
        });
        toggleSessionPin("crow-9");
        registry.execute(SESSION_ROW_COMMANDS.toggleArchive, other);
        await Bun.sleep(0);
        expect(lastToast()).toBe("Session archived");
        expect(isPinned("crow-9")).toBe(true);
        registry.execute(SESSION_ROW_COMMANDS.toggleArchive, { ...other, archived: true });
        await Bun.sleep(0);
        expect(lastToast()).toBe("Session unarchived");
        expect(requests).toEqual([{ agentId: "crow-9", archived: true }, { agentId: "crow-9", archived: false }]);
        expect(routes).toEqual([]);
        toggleSessionPin("crow-9");
    });

    test("a refused archive says why and stays on the page", async () => {
        const { registry, routes } = wired({
            setSessionArchived: async () => ({ ok: false, reason: "The session could not be saved" }),
        });
        registry.execute(SESSION_ROW_COMMANDS.toggleArchive, other);
        await Bun.sleep(0);
        expect(lastToast()).toBe("The session could not be saved");
        expect(routes).toEqual([]);
    });

    test("row commands ignore a missing session", () => {
        expect(sessionTarget(undefined)).toBeUndefined();
        expect(sessionTarget({ agentId: "" })).toBeUndefined();
        expect(sessionTarget({ agentId: "crow-9" })).toEqual({ agentId: "crow-9", title: "crow-9", workspace: "", chat: false, archived: false });
    });

    test("@core a row's delete asks for confirmation, then moves the session to the Trash", async () => {
        const trashed: Array<{ agentId: string; force: boolean }> = [];
        const { registry, routes, closedViews, deletions, refreshed } = wired({
            trashSession: async (agentId, force) => {
                trashed.push({ agentId, force: force === true });
                return { status: "trashed" };
            },
        });
        registry.execute(SESSION_ROW_COMMANDS.delete, other);
        expect(trashed).toEqual([]);
        expect(deletions.map((request) => ({ agentId: request.target.agentId, busy: request.busy })))
            .toEqual([{ agentId: "crow-9", busy: false }]);
        deletions[0]?.confirm();
        await Bun.sleep(0);
        expect(trashed).toEqual([{ agentId: "crow-9", force: true }]);
        expect(closedViews).toEqual(["crow-9"]);
        expect(refreshed()).toBe(1);
        expect(routes).toEqual([]);
        expect(lastToast()).toBe("Moved to the Trash");
    });

    test("@core a deleted session's view closes by agent id, not the active page", async () => {
        const { registry, closedViews, deletions } = wired({ trashSession: async () => ({ status: "trashed" }) });
        registry.execute(SESSION_ROW_COMMANDS.delete, { agentId: "crow-1", title: "Crow's nest", workspace: "/nests", chat: false });
        deletions[0]?.confirm();
        await Bun.sleep(0);
        expect(closedViews).toEqual(["crow-1"]);
    });

    test("@core a working session offers Stop and move to Trash before forcing", async () => {
        const attempts: boolean[] = [];
        const { registry, deletions } = wired({
            trashSession: async (_agentId, force) => {
                attempts.push(force === true);
                return { status: "trashed" };
            },
        }, undefined, 0, undefined, true);
        registry.execute(SESSION_ROW_COMMANDS.delete, other);
        deletions[0]?.confirm();
        await Bun.sleep(0);
        expect(attempts).toEqual([]);
        expect(deletions.map((request) => request.busy)).toEqual([false, true]);
        deletions[1]?.confirm();
        await Bun.sleep(0);
        expect(attempts).toEqual([true]);
        expect(lastToast()).toBe("Moved to the Trash");
    });

    test("@core a refused forced delete says the session is still working", async () => {
        const attempts: boolean[] = [];
        const { registry, deletions } = wired({
            trashSession: async (_agentId, force) => {
                attempts.push(force === true);
                return { status: "rejected", reason: "busy" };
            },
        }, undefined, 0, undefined, true);
        registry.execute(SESSION_ROW_COMMANDS.delete, other);
        deletions[0]?.confirm();
        await Bun.sleep(0);
        deletions[1]?.confirm();
        await Bun.sleep(0);
        expect(attempts).toEqual([true]);
        expect(lastToast()).toBe("The session is still working.");
    });

    test("@core deleting a project's session removes it from the project record", async () => {
        const calls: Array<{ name: string; payload: Record<string, unknown> }> = [];
        const { registry, deletions, refreshed } = wired({
            trashSession: async () => ({ status: "trashed" }),
            projects: async (name, payload) => {
                calls.push({ name, payload });
                return name === "for-session"
                    ? { ok: true, value: { project: { id: "proj_1" } } }
                    : { ok: true, value: {} };
            },
        });
        registry.execute(SESSION_ROW_COMMANDS.delete, other);
        deletions[0]?.confirm();
        await Bun.sleep(0);
        expect(calls).toEqual([
            { name: "for-session", payload: { session_id: "crow-9" } },
            { name: "remove-session", payload: { project_id: "proj_1", session_id: "crow-9" } },
        ]);
        expect(refreshed()).toBe(1);
        expect(lastToast()).toBe("Moved to the Trash");
    });

    test("@core a session in no project is not removed from any record", async () => {
        const calls: string[] = [];
        const { registry, deletions } = wired({
            trashSession: async () => ({ status: "trashed" }),
            projects: async (name) => {
                calls.push(name);
                return { ok: true, value: { project: null } };
            },
        });
        registry.execute(SESSION_ROW_COMMANDS.delete, other);
        deletions[0]?.confirm();
        await Bun.sleep(0);
        expect(calls).toEqual(["for-session"]);
    });

    test("@core a failed project removal says the project still lists the session", async () => {
        const { registry, deletions } = wired({
            trashSession: async () => ({ status: "trashed" }),
            projects: async (name) => name === "for-session"
                ? { ok: true, value: { project: { id: "proj_1" } } }
                : { ok: false, reason: "The host did not answer." },
        });
        registry.execute(SESSION_ROW_COMMANDS.delete, other);
        deletions[0]?.confirm();
        await Bun.sleep(0);
        expect(lastToast()).toBe("The project still lists the deleted session");
    });
});

describe("session row menu", () => {
    const row: SessionRow = { id: "crow-9", name: "Gull rock", workspace: "/nests/south", status: "idle", live: true, chat: false };
    const labels = (entries: ReturnType<typeof sessionRowMenu>) => entries.map((entry) => (entry.kind === "item" ? entry.label : "-"));

    test("@core offers rename, pin, files, clone, close and delete for a live session", () => {
        expect(labels(sessionRowMenu(row, false))).toEqual(["Rename…", "Color", "Change icon…", "Pin Session", "Archive Session", "Open Files Pane", "-", "Clone Session", "Close Session", "-", "Delete Session…"]);
        expect(labels(sessionRowMenu(row, true))).toContain("Unpin Session");
    });

    test("@core the files entry is offered only while the window shows Files", () => {
        expect(labels(sessionRowMenu(row, false, false))).toEqual(["Rename…", "Color", "Change icon…", "Pin Session", "Archive Session", "-", "Clone Session", "Close Session", "-", "Delete Session…"]);
        expect(labels(sessionRowMenu(row, false, true))).toContain("Open Files Pane");
    });

    test("@core a nested row offers no Pin", () => {
        const nested = labels(sessionRowMenu(row, false, true, row, false));
        expect(nested).not.toContain("Pin Session");
        expect(nested).not.toContain("Unpin Session");
        expect(nested).toContain("Archive Session");
    });

    test("the color menu offers the palette and marks the selected color", () => {
        const colors = sessionRowColorMenu("blue");
        expect(labels(colors)).toEqual(["None", "Red", "Orange", "Yellow", "Green", "Blue", "Purple", "Pink", "Gray"]);
        expect(colors.filter((entry) => entry.kind === "item" && entry.checked).map((entry) => entry.kind === "item" && entry.label)).toEqual(["Blue"]);
    });

    test("an archived child row unarchives the parent family", () => {
        const parent = { ...row, id: "parent", archived: true };
        const menu = sessionRowMenu({ ...row, parentId: "parent" }, false, true, parent);
        const entry = menu.find((item) => item.kind === "item" && item.label === "Unarchive Session");
        expect(entry?.kind === "item" ? entry.args : undefined).toEqual({
            agentId: "parent", title: row.name, workspace: row.workspace, chat: false, archived: true,
        });
    });

    test("a stopped session has nothing to close but can still be deleted", () => {
        const stopped = labels(sessionRowMenu({ ...row, live: false }, false));
        expect(stopped).not.toContain("Close Session");
        expect(stopped).toContain("Delete Session…");
    });
});
