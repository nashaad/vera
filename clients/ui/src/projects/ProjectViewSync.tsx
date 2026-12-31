import { useEffect, useRef, useSyncExternalStore } from "react";

import type { ChatEntry } from "../chat/store.ts";
import { chatTabs } from "../chat/store.ts";
import { CONTENT_AREAS } from "../layout/model.ts";
import type { ResolvedLayout } from "../layout/resolve.ts";
import { useRouter } from "../pages/router.tsx";
import { usePinnedProjects } from "../state/usePins.ts";
import { fullPageShown } from "../workbench/state.ts";
import type { SessionRow } from "../protocol/sessions.ts";
import { useViewEnvironment } from "../views/env.tsx";
import { useWorkbench } from "../workbench/context.tsx";
import { syncProjectForRoute } from "./open.ts";
import { useProjectSessionEvents } from "./sessionEvents.ts";
import { ensurePinnedProjects, eventThreadTitles, knownProjects, useWindowProjects } from "./store.ts";
import { clearProjectView, refreshProjectView, useProjectView } from "./selection.ts";
import type { ProjectRowLookup } from "./threadRows.ts";

// A session list row names the session; an open tab or chat entry stands in for one not in the list.
function rowsForSync(layout: ResolvedLayout, chats: ReadonlyMap<string, ChatEntry>, sessionRows: readonly SessionRow[]): ProjectRowLookup {
    const listed = new Map(sessionRows.map((row) => [row.id, row] as const));
    return {
        get: (id) => {
            const row = listed.get(id);
            if (row !== undefined) return row;
            for (const area of CONTENT_AREAS) {
                const session = layout.panes[area].tabs.find((tab) => tab.session?.agentId === id)?.session;
                if (session !== undefined) return {
                    id, name: session.title, workspace: session.folder ?? "", status: "idle", live: false, chat: session.chat,
                };
            }
            for (const entry of chats.values()) {
                if (entry.agentId !== id) continue;
                return { id, name: entry.title, workspace: entry.folder ?? "", status: "idle", live: false, chat: entry.chat };
            }
            return undefined;
        },
    };
}

// Keeps the fixed project tabs tied to the center: they show while the coordinator chat is there, and a
// session route opened from the list, search, recents or a restored tab opens its project the same way.
export function ProjectViewSync() {
    useProjectSessionEvents();
    const { layout, dispatch } = useWorkbench();
    const router = useRouter();
    const { connection } = useViewEnvironment();
    const sessionRows = connection.sessionRows;
    const center = layout.panes.center.activeTab;
    const chats = useSyncExternalStore(chatTabs.subscribe, chatTabs.snapshot);
    const centerAgent = center === undefined ? undefined : chats.get(center.id)?.agentId ?? center.session?.agentId;
    const stored = useProjectView();
    // The window owns the project list here so hiding the sidebar, which unmounts its view, keeps the
    // project open and the center in project mode.
    const loaded = useWindowProjects(connection.phase === "attached" && window.veraDesktop?.projects !== undefined);
    // A pinned project outside the loaded pages refreshes from its by-id summary.
    const project = stored === undefined
        ? undefined
        : loaded.projects.find((candidate) => candidate.id === stored.project.id)
            ?? loaded.pinnedProjects.get(stored.project.id)
            ?? stored.project;
    const fullPage = fullPageShown(router.workbench);
    const pins = usePinnedProjects(loaded.status === "ready");
    const openId = stored?.project.id;
    // Pins and the open project can sit outside the loaded pages, so their summaries are read by id.
    useEffect(() => {
        if (loaded.status !== "ready") return;
        ensurePinnedProjects(pins, openId);
    }, [loaded.status, loaded.projects, loaded.pinnedProjects, pins, openId]);
    useEffect(() => {
        // A full page covers the center for a while; the project is still open when its chat comes back.
        if (stored === undefined || fullPage) return;
        // A project without a coordinator has no center chat to follow; its view lives while Home is the page.
        if (stored.coordinatorless === true) {
            if (router.route.kind !== "home") clearProjectView();
            return;
        }
        if (center === undefined || centerAgent !== stored.coordinatorId) clearProjectView();
    }, [center, centerAgent, stored, router.route.kind, fullPage]);
    const projectOpen = stored !== undefined;
    const libraryShowing = router.route.kind === "library";
    const backOnProject = stored?.coordinatorless === true
        ? router.route.kind === "home"
        : router.route.kind === "session" && router.route.agentId === stored?.coordinatorId;
    const closedForLibrary = useRef(false);
    // Opening the Library closes the project's right pane once, so a page opened beside the Library can still
    // show it. Returning to the project's own page opens the pane again.
    useEffect(() => {
        if (projectOpen && libraryShowing) {
            closedForLibrary.current = true;
            dispatch({ type: "setLocationVisible", location: "rightPane", visible: false });
            return;
        }
        if (projectOpen && !backOnProject) return;
        if (closedForLibrary.current && backOnProject) {
            dispatch({ type: "setLocationVisible", location: "rightPane", visible: true });
        }
        closedForLibrary.current = false;
    }, [projectOpen, libraryShowing, backOnProject, dispatch]);
    useEffect(() => {
        const result = syncProjectForRoute({
            host: { layout, dispatch },
            route: router.route,
            projects: knownProjects(),
            rows: rowsForSync(layout, chats, sessionRows ?? []),
            chats,
            view: stored,
            threadTitles: eventThreadTitles(),
        });
        // A thread opened from outside its project leaves the coordinator in the center, so the page follows it.
        const route = router.route;
        if (result.kind === "thread" && route.kind === "session" && result.coordinator.id !== route.agentId) {
            router.navigate({ kind: "session", agentId: result.coordinator.id, title: result.project.title });
        }
    }, [layout, dispatch, router, loaded.projects, loaded.pinnedProjects, chats, stored, sessionRows]);
    useEffect(() => {
        if (stored === undefined || project === undefined || project === stored.project) return;
        refreshProjectView(project);
    }, [stored, project]);
    useEffect(() => () => clearProjectView(), []);
    return null;
}
