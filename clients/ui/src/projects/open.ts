import { showOrOpenChatTab, type ChatTabHost } from "../chat/open.ts";
import type { ContentAreaId } from "../layout/model.ts";
import type { ResolvedLayout } from "../layout/resolve.ts";
import { ARTIFACTS_PAGE } from "../overlays/search-open.ts";
import { openAnnexPath, type PageHost } from "../pagepane/open.ts";
import { pageFramePath } from "../pagepane/resolve-request.ts";
import { pageTabs } from "../pagepane/store.ts";
import type { AnnexPage } from "../protocol/bridge.ts";
import type { ProjectSessionRef, ProjectSummary } from "../protocol/projects.ts";
import type { SessionRow } from "../protocol/sessions.ts";
import { projectCoordinator, shortProjectSessionId, type ProjectRowLookup } from "./threadRows.ts";

export const PROJECT_ARTIFACTS_PAGE = ARTIFACTS_PAGE;
const ARTIFACTS_PAGE_INFO: AnnexPage = { label: "Artifacts", path: ARTIFACTS_PAGE };

export interface ProjectTabMatch {
    readonly tab: string;
    readonly area: ContentAreaId;
}

export interface ProjectOpenHost extends PageHost, ChatTabHost {}

export function projectArtifactsPath(sessionId: string): string {
    return `${ARTIFACTS_PAGE}?session=${encodeURIComponent(sessionId)}`;
}

// The Artifacts tab already showing this session, in either column.
export function findSessionArtifactsTab(layout: ResolvedLayout, sessionId: string): ProjectTabMatch | undefined {
    for (const area of ["center", "rightPane"] as const) {
        for (const tab of layout.panes[area].tabs) {
            if (tab.item !== undefined) continue;
            const shown = pageTabs.get(tab.id);
            if (shown === undefined) continue;
            const cut = shown.indexOf("?");
            const path = cut === -1 ? shown : shown.slice(0, cut);
            if (pageFramePath(path) !== ARTIFACTS_PAGE) continue;
            const query = new URLSearchParams(cut === -1 ? "" : shown.slice(cut + 1));
            if (query.get("session") === sessionId) return { tab: tab.id, area };
        }
    }
    return undefined;
}

function chatTitle(project: ProjectSummary, session: ProjectSessionRef, row: SessionRow | undefined): string {
    if (row?.name !== undefined && row.name !== "") return row.name;
    return session.role === "coordinator" ? project.title : shortProjectSessionId(session.id);
}

// Focuses the session's Artifacts tab or opens it in the center, then shows its Chat tab. A Chat tab in the
// center stays inactive so the Artifacts tab the person asked for remains in front.
export function openProjectSession(
    host: ProjectOpenHost,
    project: ProjectSummary,
    session: ProjectSessionRef,
    row: SessionRow | undefined,
    artifactsPage: AnnexPage | undefined,
): void {
    const match = findSessionArtifactsTab(host.layout, session.id);
    let artifactsShown = true;
    if (match !== undefined) {
        if (match.area === "rightPane") host.dispatch({ type: "setLocationVisible", location: "rightPane", visible: true });
        host.dispatch({ type: "activateTab", tab: match.tab });
    } else {
        artifactsShown = openAnnexPath(host, artifactsPage ?? ARTIFACTS_PAGE_INFO, projectArtifactsPath(session.id), undefined, "center") !== undefined;
    }
    showOrOpenChatTab(host, {
        kind: "session",
        agentId: session.id,
        title: chatTitle(project, session, row),
        folder: row?.workspace === undefined || row.workspace === "" ? undefined : row.workspace,
        chat: row?.chat ?? false,
    }, "rightPane", !artifactsShown);
}

// A project without a coordinator has nothing to open.
export function openProject(
    host: ProjectOpenHost,
    project: ProjectSummary,
    rows: ProjectRowLookup,
    artifactsPage: AnnexPage | undefined,
): boolean {
    const coordinator = projectCoordinator(project);
    if (coordinator === undefined) return false;
    openProjectSession(host, project, coordinator, rows.get(coordinator.id), artifactsPage);
    return true;
}

export function openProjectThread(
    host: ProjectOpenHost,
    project: ProjectSummary,
    thread: ProjectSessionRef,
    rows: ProjectRowLookup,
    artifactsPage: AnnexPage | undefined,
): void {
    openProjectSession(host, project, thread, rows.get(thread.id), artifactsPage);
}

export function artifactsPageFrom(pages: readonly AnnexPage[]): AnnexPage | undefined {
    return pages.find((page) => page.path === ARTIFACTS_PAGE);
}
