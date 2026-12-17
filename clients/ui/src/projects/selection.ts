import { useSyncExternalStore } from "react";

import type { ProjectSessionRef, ProjectSummary } from "../protocol/projects.ts";

// The project whose fixed right-pane tabs are showing. `project` is the summary the row opened with.
export interface ProjectView {
    readonly project: ProjectSummary;
    // The coordinator's session id, or the project id when the project has no coordinator.
    readonly coordinatorId: string;
    // The project has no coordinator, so its panel does not follow a center chat.
    readonly coordinatorless?: true;
    // The project's thread ids when the view was selected; absent on hand-built test views.
    readonly knownThreadIds?: ReadonlySet<string>;
}

// The right pane's fixed project tabs. The panel is undefined while a layout tab is in front.
export type ProjectPanel = "threads" | "context";

export interface ProjectPanelState {
    readonly coordinatorId: string;
    readonly panel: ProjectPanel;
    // The layout tab that was active when the panel opened. Any other active tab puts a layout tab back in front.
    readonly baseTab?: string;
}

export interface FollowedThread {
    readonly coordinatorId: string;
    readonly threadId: string;
    readonly title: string;
}

let projectView: ProjectView | undefined;
let panelState: ProjectPanelState | undefined;
let followedThread: FollowedThread | undefined;
const listeners = new Set<() => void>();

function changed(): void {
    for (const listener of listeners) listener();
}

export function selectProjectView(project: ProjectSummary, coordinatorId: string): void {
    projectView = { project, coordinatorId, knownThreadIds: new Set(projectThreadIds(project)) };
    changed();
}

// The anchor is the project id, which no session uses, so no chat stands in as the coordinator.
export function selectCoordinatorlessProject(project: ProjectSummary): void {
    projectView = {
        project, coordinatorId: project.id, coordinatorless: true, knownThreadIds: new Set(projectThreadIds(project)),
    };
    changed();
}

// Takes every thread the project lists now into the open view's baseline, so none of them opens again.
export function rememberProjectThreads(project: ProjectSummary): void {
    if (projectView?.project.id !== project.id) return;
    projectView = { ...projectView, project, knownThreadIds: new Set(projectThreadIds(project)) };
    changed();
}

// The loaded project of the same id refreshes the summary the row opened with.
export function refreshProjectView(project: ProjectSummary): void {
    if (projectView?.project.id !== project.id) return;
    projectView = { ...projectView, project };
    changed();
}

export function selectProjectPanel(coordinatorId: string, panel: ProjectPanel, baseTab?: string): void {
    panelState = baseTab === undefined ? { coordinatorId, panel } : { coordinatorId, panel, baseTab };
    changed();
}

// Records the tab the panel opened over, once its view knows the active tab. Empty means no tab was active.
export function adoptProjectPanelBase(coordinatorId: string, baseTab: string | undefined): void {
    if (panelState?.coordinatorId !== coordinatorId || panelState.baseTab !== undefined) return;
    panelState = { ...panelState, baseTab: baseTab ?? "" };
    changed();
}

export function clearProjectPanel(): void {
    if (panelState === undefined) return;
    panelState = undefined;
    changed();
}

export function selectProjectThread(coordinatorId: string, threadId: string, title: string): void {
    panelState = undefined;
    followedThread = { coordinatorId, threadId, title };
    changed();
}

export function clearProjectThread(): void {
    if (followedThread === undefined) return;
    followedThread = undefined;
    changed();
}

// Leaving a project drops its fixed tabs and its selected thread.
export function clearProjectView(): void {
    if (projectView === undefined && panelState === undefined && followedThread === undefined) return;
    projectView = undefined;
    panelState = undefined;
    followedThread = undefined;
    changed();
}

function projectThreadIds(project: ProjectSummary): readonly string[] {
    return (project.sessions ?? []).filter((session) => session.role === "thread").map((session) => session.id);
}

// Threads the project gained since its view opened, in project order. The view refreshes its summary without
// resetting the baseline, so a thread the coordinator starts is detected exactly once.
export function unseenProjectThreads(view: ProjectView | undefined, project: ProjectSummary): readonly ProjectSessionRef[] {
    const seen = view?.knownThreadIds;
    if (seen === undefined) return [];
    return (project.sessions ?? []).filter((session) => session.role === "thread" && !seen.has(session.id));
}

// The panel stays in front only while the tab it opened over is still the active one.
export function projectPanelFits(panel: ProjectPanelState | undefined, activeTab: string | undefined): boolean {
    return panel !== undefined && (panel.baseTab === undefined || panel.baseTab === (activeTab ?? ""));
}

export function projectViewState(): ProjectView | undefined {
    return projectView;
}

// How a session belongs to the open project, or undefined for a session it does not own.
export function projectSessionRole(view: ProjectView, sessionId: string): "coordinator" | "thread" | undefined {
    if (view.coordinatorId === sessionId) return "coordinator";
    return view.project.sessions?.some((session) => session.id === sessionId) === true ? "thread" : undefined;
}

export function projectPanelState(): ProjectPanelState | undefined {
    return panelState;
}

export function followedProjectThread(): FollowedThread | undefined {
    return followedThread;
}

function subscribe(listener: () => void): () => void {
    listeners.add(listener);
    return () => listeners.delete(listener);
}

export function useProjectView(): ProjectView | undefined {
    return useSyncExternalStore(subscribe, projectViewState, projectViewState);
}

export function useProjectPanel(coordinatorId: string | undefined): ProjectPanelState | undefined {
    const current = (): ProjectPanelState | undefined => (
        coordinatorId !== undefined && panelState?.coordinatorId === coordinatorId ? panelState : undefined
    );
    return useSyncExternalStore(subscribe, current, current);
}

export function useFollowedProjectThread(): FollowedThread | undefined {
    const current = (): FollowedThread | undefined => followedThread;
    return useSyncExternalStore(subscribe, current, current);
}
