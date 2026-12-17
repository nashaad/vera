import { sessionPlace, type Route, type SessionRoute } from "../pages/routes.ts";
import type { LayoutState, PaneTab } from "../layout/model.ts";
import { chatTabs } from "../chat/store.ts";
import { showToast } from "../overlays/toasts.ts";
import type { DesktopBridge } from "../protocol/bridge.ts";
import type { BackgroundCommandCountResult } from "../protocol/backgroundCommands.ts";
import { CORE_CONTAINERS } from "../registry/core.ts";
import { activeSession, whenSessionActive } from "../session/activeSession.ts";
import { renameSession } from "../session/rename.ts";
import { openSessionSheet } from "../session/sessionSheets.ts";
import { requestProjectsReload } from "../projects/store.ts";
import { clearProjectView, projectViewState } from "../projects/selection.ts";
import { setSidebarGrouping } from "../state/useSidebarGrouping.ts";
import { toggleSessionPin } from "../state/usePins.ts";
import { LAYOUT_COMMANDS } from "./layout-commands.ts";
import { SIDEBAR_COMMANDS } from "./sidebar-commands.ts";
import type { CommandRegistry } from "./registry.ts";
import { SESSION_COMMANDS } from "./session-commands.ts";

export interface SessionWindowDeps {
    readonly navigate: (route: Route) => void;
    readonly leaveSession: (contentId: string) => void;
    // The route of the session that started the given one, if the session list knows it.
    readonly parentRoute: (agentId: string) => SessionRoute | undefined;
    readonly bridge: () => DesktopBridge | undefined;
    readonly backgroundCommandCount: (agentId: string) => Promise<BackgroundCommandCountResult>;
    readonly warnAboutBackgroundCommands: (target: SessionTarget, count: number, confirm: () => void) => void;
    // Asks for confirmation; a busy request warns that the session is still working.
    readonly confirmDeleteSession: (request: DeleteSessionRequest) => void;
    // Asks for confirmation before a project and its sessions move to the Trash.
    readonly confirmDeleteProject: (request: DeleteProjectRequest) => void;
    // The live session list's view of whether the session is mid-turn.
    // True when the live list says the session is mid-turn; undefined when it does not list it.
    readonly sessionWorking: (agentId: string) => boolean | undefined;
    // Reads the session list again so the deleted session's row leaves the sidebar.
    readonly refreshSessions: () => void;
    // Closes every tab showing the session, by agent id, and goes Home when no chat remains.
    readonly closeSessionView: (agentId: string) => void;
}

// A session named by a sidebar row, which need not be the open one.
export interface SessionTarget {
    readonly agentId: string;
    readonly title: string;
    readonly workspace: string;
    readonly chat: boolean;
    readonly archived?: boolean;
}

export interface DeleteSessionRequest {
    readonly target: SessionTarget;
    // True once the host refused a working session; confirming again stops it first.
    readonly busy: boolean;
    readonly confirm: () => void;
}

export interface ProjectDeleteTarget {
    readonly id: string;
    readonly title: string;
    readonly sessionCount: number;
}

export interface DeleteProjectRequest {
    readonly target: ProjectDeleteTarget;
    readonly confirm: () => void;
}

export const PROJECT_COMMANDS = { delete: "projects.delete" } as const;

// Commands on a sidebar row's session. They take the row as their argument, so the palette does not list them.
export const SESSION_ROW_COMMANDS = {
    rename: "sessions.rename",
    togglePin: "sessions.togglePin",
    toggleArchive: "sessions.toggleArchive",
    openFiles: "sessions.openFiles",
    clone: "sessions.clone",
    close: "sessions.close",
    delete: "sessions.delete",
} as const;

export function sessionViewPlacement(layout: LayoutState, contentId: string): "center" | "rightPane" | undefined {
    if (layout.panes.center.tabs.some((tab) => tab.id === contentId)) return "center";
    return layout.panes.rightPane.tabs.some((tab) => tab.id === contentId) ? "rightPane" : undefined;
}

export interface SessionViewClose {
    // Every tab showing the session, which the caller closes.
    readonly tabs: readonly string[];
    // The page belonged to the deleted session or no chat would remain in the center.
    readonly home: boolean;
}

// A tab's session is in the chat store, or on the tab before that entry exists. The page's content id is not
// the agent id and is cleared when its last page unmounts.
export function planSessionViewClose(layout: LayoutState, route: Route, agentId: string): SessionViewClose {
    const shows = (tab: PaneTab): boolean =>
        (chatTabs.get(tab.id)?.agentId ?? tab.session?.agentId) === agentId || tab.id === agentId;
    const center = layout.panes.center.tabs;
    const tabs = [...center, ...layout.panes.rightPane.tabs].filter(shows).map((tab) => tab.id);
    const centerRemoved = center.some(shows);
    const remainingChats = center.filter((tab) => !tabs.includes(tab.id) && tab.container === CORE_CONTAINERS.chat).length;
    const routeRemoved = route.kind === "session" && route.agentId === agentId;
    const chatPage = route.kind === "home" || route.kind === "session";
    return { tabs, home: routeRemoved || (centerRemoved && remainingChats === 0 && chatPage) };
}

export function sessionTarget(args: unknown): SessionTarget | undefined {
    if (typeof args !== "object" || args === null) return undefined;
    const fields = args as Record<string, unknown>;
    if (typeof fields.agentId !== "string" || fields.agentId.length === 0) return undefined;
    return {
        agentId: fields.agentId,
        title: typeof fields.title === "string" ? fields.title : fields.agentId,
        workspace: typeof fields.workspace === "string" ? fields.workspace : "",
        chat: fields.chat === true,
        archived: fields.archived === true,
    };
}

// The host moves a trashed session's files to the system Trash; its scratch folder is deleted.
const TRASH_FAILURE_TEXT: Record<"busy" | "not_found" | "failed", string> = {
    busy: "The session is still working.",
    not_found: "That session is no longer there.",
    failed: "The session could not be moved to the Trash.",
};

// The projects extension answers `for-session` with the project that lists it, or null.
function projectIdOf(value: unknown): string | undefined {
    if (typeof value !== "object" || value === null) return undefined;
    const project = (value as { readonly project?: unknown }).project;
    if (typeof project !== "object" || project === null) return undefined;
    const id = (project as { readonly id?: unknown }).id;
    return typeof id === "string" && id.length > 0 ? id : undefined;
}

export function projectDeleteTargetOf(args: unknown): ProjectDeleteTarget | undefined {
    if (typeof args !== "object" || args === null) return undefined;
    const fields = args as Record<string, unknown>;
    if (typeof fields.id !== "string" || fields.id.length === 0) return undefined;
    if (typeof fields.title !== "string") return undefined;
    const count = fields.sessionCount;
    if (typeof count !== "number" || !Number.isInteger(count) || count < 0) return undefined;
    return { id: fields.id, title: fields.title, sessionCount: count };
}

// The projects extension answers `delete` with the session ids the project listed; anything else is none.
function deletedSessionIds(value: unknown): readonly string[] {
    if (typeof value !== "object" || value === null) return [];
    const sessions = (value as { readonly sessions?: unknown }).sessions;
    if (!Array.isArray(sessions)) return [];
    return sessions.filter((id): id is string => typeof id === "string");
}

const PROJECT_DELETE_FAILED_TEXT = "The project could not be deleted.";

function projectDeleteResultText(failed: number): string {
    if (failed === 0) return "Project deleted";
    const noun = failed === 1 ? "session" : "sessions";
    return `Project deleted. ${failed} ${noun} could not be moved to the Trash.`;
}

function routeTo(target: SessionTarget): SessionRoute {
    return { kind: "session", agentId: target.agentId, title: target.title, ...sessionPlace(target.workspace, target.chat) };
}

// Rename, clone, close and parent for the open session, and the same for a sidebar row's session.
export function registerSessionWindowCommands(registry: CommandRegistry, deps: SessionWindowDeps): () => void {
    const open = (target: SessionTarget): void => {
        if (activeSession()?.agentId !== target.agentId) deps.navigate(routeTo(target));
    };
    const clone = (bridge: DesktopBridge, source: SessionTarget): void => {
        void bridge.cloneSession(source.agentId).then((result) => {
            if (!result.ok) {
                showToast(result.reason, "danger");
                return;
            }
            deps.navigate({
                kind: "session",
                agentId: result.agentId,
                title: `Clone of ${source.title}`,
                ...sessionPlace(result.workspace, source.chat),
            });
            showToast("Cloned the session", "success");
        });
    };
    const finishClose = (bridge: DesktopBridge, target: SessionTarget): void => {
        const session = activeSession();
        const leave = session?.agentId === target.agentId ? session.contentId : undefined;
        void bridge.closeSession(target.agentId).then((result) => {
            if (!result.ok) {
                showToast(result.reason, "danger");
                return;
            }
            if (leave !== undefined) deps.leaveSession(leave);
            showToast("Session closed", "success");
        });
    };
    const close = (bridge: DesktopBridge, target: SessionTarget): void => {
        void deps.backgroundCommandCount(target.agentId).then((result) => {
            if (!result.ok) {
                finishClose(bridge, target);
                return;
            }
            if (result.count > 0) {
                deps.warnAboutBackgroundCommands(target, result.count, () => finishClose(bridge, target));
                return;
            }
            finishClose(bridge, target);
        }).catch(() => finishClose(bridge, target));
    };
    const onActive = (run: (bridge: DesktopBridge, session: SessionTarget) => void) => () => {
        const session = activeSession();
        if (session === undefined) return;
        run(session.bridge, { agentId: session.agentId, title: session.title, workspace: session.folder ?? "", chat: session.chat });
    };
    // Removes the session from the project record that lists it; the record is the only place a project shows it.
    const forgetInProject = async (bridge: DesktopBridge, agentId: string): Promise<boolean> => {
        const projects = bridge.projects;
        if (projects === undefined) return true;
        try {
            const found = await projects("for-session", { session_id: agentId });
            const projectId = found.ok ? projectIdOf(found.value) : undefined;
            if (projectId === undefined) return true;
            const removed = await projects("remove-session", { project_id: projectId, session_id: agentId });
            if (!removed.ok) return false;
            requestProjectsReload();
            return true;
        } catch {
            return false;
        }
    };
    const finishDelete = (bridge: DesktopBridge, target: SessionTarget): void => {
        deps.closeSessionView(target.agentId);
        deps.refreshSessions();
        showToast("Moved to the Trash", "success");
        void forgetInProject(bridge, target.agentId).then((forgotten) => {
            if (!forgotten) showToast("The project still lists the deleted session", "danger");
        });
    };
    const attemptDelete = (bridge: DesktopBridge, target: SessionTarget, force: boolean): void => {
        void bridge.trashSession(target.agentId, force).then((result) => {
            if (result.status === "trashed") {
                finishDelete(bridge, target);
                return;
            }
            showToast(TRASH_FAILURE_TEXT[result.reason], "danger");
        }).catch(() => showToast(TRASH_FAILURE_TEXT.failed, "danger"));
    };
    // An idle session goes on the confirmed request with force, so an open chat needs one sheet.
    // A session mid-turn, or one the list does not know, is asked again before the turn is stopped.
    const deleteSession = (bridge: DesktopBridge, target: SessionTarget): void => {
        deps.confirmDeleteSession({
            target,
            busy: false,
            confirm: () => {
                if (deps.sessionWorking(target.agentId) !== false) {
                    deps.confirmDeleteSession({ target, busy: true, confirm: () => attemptDelete(bridge, target, true) });
                    return;
                }
                attemptDelete(bridge, target, true);
            },
        });
    };
    // Asks the projects record to delete the project; undefined means nothing was deleted and no session is touched.
    const deleteProjectRecord = async (bridge: DesktopBridge, projectId: string): Promise<readonly string[] | undefined> => {
        const projects = bridge.projects;
        if (projects === undefined) return undefined;
        try {
            const result = await projects("delete", { id: projectId });
            return result.ok ? deletedSessionIds(result.value) : undefined;
        } catch {
            return undefined;
        }
    };
    // True when the session is in the Trash, or was already gone; a closed view for either.
    const trashProjectSession = async (bridge: DesktopBridge, agentId: string): Promise<boolean> => {
        try {
            const result = await bridge.trashSession(agentId, true);
            if (result.status === "trashed" || result.reason === "not_found") {
                deps.closeSessionView(agentId);
                return true;
            }
            return false;
        } catch {
            return false;
        }
    };
    const trashProjectSessions = async (bridge: DesktopBridge, sessionIds: readonly string[]): Promise<number> => {
        let failed = 0;
        for (const agentId of sessionIds) {
            if (!(await trashProjectSession(bridge, agentId))) failed += 1;
        }
        return failed;
    };
    const deleteProject = async (bridge: DesktopBridge, target: ProjectDeleteTarget): Promise<void> => {
        const sessionIds = await deleteProjectRecord(bridge, target.id);
        if (sessionIds === undefined) {
            showToast(PROJECT_DELETE_FAILED_TEXT, "danger");
            return;
        }
        if (projectViewState()?.project.id === target.id) clearProjectView();
        const failed = await trashProjectSessions(bridge, sessionIds);
        requestProjectsReload();
        deps.refreshSessions();
        showToast(projectDeleteResultText(failed), failed === 0 ? "success" : "danger");
    };
    const onRow = (run: (target: SessionTarget) => void) => (args: unknown) => {
        const target = sessionTarget(args);
        if (target !== undefined) run(target);
    };
    const withBridge = (run: (bridge: DesktopBridge, target: SessionTarget) => void) => onRow((target) => {
        const bridge = deps.bridge();
        if (bridge !== undefined) run(bridge, target);
    });

    const disposers = [
        registry.register({
            id: SESSION_COMMANDS.rename,
            title: "Rename Session…",
            run: (args) => {
                const session = activeSession();
                if (session === undefined) return;
                const name = typeof args === "string" ? args.trim() : "";
                if (name.length === 0) {
                    openSessionSheet("rename");
                    return;
                }
                void renameSession(session, name).then((result) => {
                    if (result.ok) showToast(`Renamed to ${result.name ?? name}`, "success");
                    else showToast(result.message, "danger");
                });
            },
        }),
        registry.register({ id: SESSION_COMMANDS.clone, title: "Clone Session", run: onActive(clone) }),
        registry.register({
            id: SESSION_COMMANDS.close,
            title: "Close Session",
            run: onActive((bridge, session) => close(bridge, session)),
        }),
        registry.register({
            id: SESSION_COMMANDS.parent,
            title: "Go to Parent Session",
            run: () => {
                const session = activeSession();
                if (session === undefined) return;
                const parent = deps.parentRoute(session.agentId);
                if (parent === undefined) showToast("This session has no parent", "info");
                else deps.navigate(parent);
            },
        }),
        registry.register({
            id: SESSION_ROW_COMMANDS.rename,
            title: "Rename Session…",
            needsArgs: true,
            run: onRow((target) => {
                open(target);
                whenSessionActive(target.agentId, () => openSessionSheet("rename"));
            }),
        }),
        registry.register({
            id: SESSION_ROW_COMMANDS.togglePin,
            title: "Pin Session",
            needsArgs: true,
            run: onRow((target) => toggleSessionPin(target.agentId)),
        }),
        registry.register({
            id: SESSION_ROW_COMMANDS.toggleArchive,
            title: "Archive Session",
            needsArgs: true,
            run: withBridge((bridge, target) => {
                const archived = target.archived !== true;
                void bridge.setSessionArchived(target.agentId, archived).then((result) => {
                    if (!result.ok) showToast(result.reason, "danger");
                    else showToast(archived ? "Session archived" : "Session unarchived", "success");
                });
            }),
        }),
        registry.register({
            id: SESSION_ROW_COMMANDS.openFiles,
            title: "Open Files Pane",
            needsArgs: true,
            run: onRow((target) => {
                open(target);
                registry.execute(LAYOUT_COMMANDS.containerActivate, { container: CORE_CONTAINERS.files });
            }),
        }),
        registry.register({
            id: SIDEBAR_COMMANDS.groupFolder,
            title: "Group Sessions by Folder",
            paletteHidden: true,
            run: () => setSidebarGrouping("folder"),
        }),
        registry.register({
            id: SIDEBAR_COMMANDS.groupNone,
            title: "Group Sessions by None",
            paletteHidden: true,
            run: () => setSidebarGrouping("none"),
        }),
        registry.register({ id: SESSION_ROW_COMMANDS.clone, title: "Clone Session", needsArgs: true, run: withBridge(clone) }),
        registry.register({
            id: SESSION_ROW_COMMANDS.close,
            title: "Close Session",
            needsArgs: true,
            run: withBridge((bridge, target) => close(bridge, target)),
        }),
        registry.register({
            id: PROJECT_COMMANDS.delete,
            title: "Delete Project…",
            needsArgs: true,
            run: (args) => {
                const target = projectDeleteTargetOf(args);
                const bridge = deps.bridge();
                if (target === undefined || bridge === undefined) return;
                deps.confirmDeleteProject({ target, confirm: () => void deleteProject(bridge, target) });
            },
        }),
        registry.register({
            id: SESSION_ROW_COMMANDS.delete,
            title: "Delete Session…",
            needsArgs: true,
            run: withBridge(deleteSession),
        }),
    ];
    return () => {
        for (const dispose of disposers) dispose();
    };
}
