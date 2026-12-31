import { CatalogNavigation, CatalogPage } from "./CatalogPage.tsx";
import { useContext, useEffect, useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from "react";

import { ViewEnvContext } from "../../views/env.tsx";

import { isArcListRoute, type ArcListRoute, type Route, type TaskScope } from "../routes.ts";
import { TaskViewNavigation, TaskViewNavigationContext } from "./TaskViewNavigation.tsx";
import { ArcDesktopProvider } from "./ArcDesktop.tsx";
import { LiveProjects } from "./LiveProjects.tsx";
import { LiveTasks } from "./LiveTasks.tsx";
import { QueuePage } from "./QueuePage.tsx";
import { ArcProjectsPage } from "./ProjectsPage.tsx";
import { ArcTaskPage } from "./TaskPage.tsx";
import { ArcTasksPage } from "./TasksPage.tsx";
import type { ArcTaskListOptions } from "./TaskFilters.tsx";
import { ArcTodosPage } from "./TodosPage.tsx";
import { ArcHomePage } from "./home/ArcHomePage.tsx";
import { useHomeSettings, type HomeSettingsState } from "./home/use-home-settings.ts";
import { ArcFrame, currentTabId, type ArcPaneSwitch, type ArcTabId } from "./ArcFrame.tsx";
import { ArcHeaderSlot } from "./ArcHeader.tsx";
import { useTaskOpening, type TaskPreviewTarget } from "./use-task-opening.ts";
import type { ArcSource } from "./arc-source.ts";
import { ArcCreatedTaskContext } from "./create-focus.ts";
import { notifySavedFilters, type ArcSavedFilterSource } from "./saved-filters.ts";
import { openSavedTaskView, savedTaskInput, type OpenedSavedTaskView } from "./saved-task-view.ts";
import { useArcSources, type ArcSources } from "./sources.tsx";
import type { ArcDisplaySettings, ArcTodosPageSource } from "./types.ts";
import { useArcDisplay } from "./use-arc-display.ts";
import { ArcPageShownContext } from "./live-controls.tsx";
import { createShownState } from "./visibility-source.ts";

type ArcOpenTasks = (id?: number, criteria?: ArcTaskListOptions, showSaved?: boolean, recent?: boolean) => void;

interface TasksViewProps {
    readonly onOpenTask: (id: string) => void;
    readonly source?: ArcSavedFilterSource;
    readonly arc?: ArcSource;
    readonly scope?: TaskScope;
    readonly criteria?: ArcTaskListOptions;
    readonly saved?: OpenedSavedTaskView;
}

function TasksView({ onOpenTask, source, arc, saved, scope, criteria }: TasksViewProps) {
    const [display, setDisplay] = useArcDisplay("tasks", saved?.display, scope !== undefined);
    const navigation = useContext(TaskViewNavigationContext);
    const initialFilter = saved?.filter ?? criteria ?? (scope ? { project: scope.project, ...(scope.epic === undefined ? {} : { epic: scope.epic }) } : undefined);
    const saveFilter = source === undefined ? undefined : async (name: string, filter: ArcTaskListOptions, view: ArcDisplaySettings): Promise<void> => {
        const input = savedTaskInput(name, filter, view);
        const savedFilter = await source.createSavedFilter(input, true);
        document.dispatchEvent(new CustomEvent("arc-saved-filter-created", { detail: { source, savedFilter } }));
        notifySavedFilters(source);
        if (navigation?.savedFocus) navigation.savedFocus.current = true;
        navigation?.open(savedFilter.id);
    };
    return <>
        {arc ? <LiveTasks
            source={arc}
            display={display}
            onDisplayChange={setDisplay}
            onOpenTask={onOpenTask}
            onSaveFilter={saveFilter}
            initialFilter={initialFilter}
        /> : <ArcTasksPage
            rows={{ state: "unknown" }}
            display={display}
            onDisplayChange={setDisplay}
            onOpenTask={onOpenTask}
            onSaveFilter={saveFilter}
            initialFilter={initialFilter}
        />}
    </>;
}

interface SavedTasksProps {
    readonly id: number;
    readonly source?: ArcSavedFilterSource;
    readonly arc?: ArcSource;
    readonly onOpenTask: (id: string) => void;
}

function SavedTasks({ id, source, arc, onOpenTask }: SavedTasksProps) {
    const navigation = useContext(TaskViewNavigationContext);
    const [state, setState] = useState<{ value?: OpenedSavedTaskView; name?: string; missing?: boolean; error?: string }>({});
    useEffect(() => {
        let current = true;
        if (source === undefined) {
            setState({ error: "Saved filters are not available." });
        } else {
            setState({});
            void source.getSavedFilter(id).then((saved) => {
                if (!current) return;
                if (saved === null) {
                    setState({ missing: true, error: "Saved search not found." });
                    notifySavedFilters(source, id);
                    return;
                }
                try {
                    const value = openSavedTaskView(saved);
                    setState({ value, name: saved.name });
                } catch (cause) {
                    setState({ error: cause instanceof Error ? cause.message : "Could not open the saved filter." });
                }
            }, (cause: unknown) => {
                if (current) setState({ error: cause instanceof Error ? cause.message : "Could not open the saved filter." });
            });
        }
        return () => {
            current = false;
        };
    }, [id, source, arc]);
    if (state.value !== undefined) {
        return <TaskViewNavigationContext.Provider value={navigation && { ...navigation, savedName: state.name }}><TasksView onOpenTask={onOpenTask} source={source} arc={arc} saved={state.value} /></TaskViewNavigationContext.Provider>;
    }
    if (state.missing && navigation) {
        return <TaskViewNavigationContext.Provider value={{ ...navigation, savedMissing: true }}><TasksView onOpenTask={onOpenTask} source={source} arc={arc} /></TaskViewNavigationContext.Provider>;
    }
    return <div className="arc-page-scroll">
        <main className={navigation ? "arc-page arc-workspace arc-task-workspace" : "arc-page"}>
            {navigation && <div className="arc-work-toolbar"><TaskViewNavigation /></div>}
            <div className="arc-empty" role={state.error === undefined ? "status" : "alert"}>
                {state.error ?? "Loading saved filter..."}
            </div>
        </main>
    </div>;
}

function Projects({ source }: { readonly source?: ArcSource }) {
    const [display, setDisplay] = useArcDisplay("projects");
    if (source) return <LiveProjects source={source} display={display} onDisplayChange={setDisplay} />;
    return <ArcProjectsPage rows={{ state: "unknown" }} display={display} onDisplayChange={setDisplay} />;
}

function Todos({ source }: { readonly source?: ArcTodosPageSource }) {
    const [display, setDisplay] = useArcDisplay("todos");
    return <ArcTodosPage
        rows={{ state: "unknown" }}
        source={source}
        display={display}
        onDisplayChange={setDisplay}
    />;
}

interface ArcRoutesProps {
    readonly route: Route;
    readonly sources: ArcSources;
    // The opener for list rows, which may use the right pane.
    readonly openRow: (id: string) => void;
    // The opener for links inside a task page.
    readonly onOpenTask: (id: string) => void;
    readonly onOpenTasks?: ArcOpenTasks;
    readonly homeSettings: HomeSettingsState;
    readonly homeAssessment: boolean;
    readonly onNewTask?: (title?: string) => void;
}

function ArcRoutes({ route, sources, openRow, onOpenTask, onOpenTasks, homeSettings, homeAssessment, onNewTask }: ArcRoutesProps) {
    const catalog = useContext(CatalogNavigation);
    if (route.kind === "arcHome") {
        if (sources.arc === undefined) return <div className="arc-empty" role="status">Task data is not loaded.</div>;
        return <ArcHomePage homeSettings={homeSettings} assessment={homeAssessment} onOpenTask={openRow}
            {...(onOpenTasks ? { onOpenTasks } : {})} {...(onNewTask ? { onNewTask } : {})} />;
    }
    if (route.kind === "arcTasks") {
        if (route.savedFilterId !== undefined) {
            return <SavedTasks key={route.savedFilterId} id={route.savedFilterId} source={sources.savedFilters} arc={sources.arc} onOpenTask={openRow} />;
        }
        return <TasksView key={`${route.recent ?? "default"}/${route.scope?.project ?? ""}/${route.scope?.epic ?? ""}/${JSON.stringify(route.criteria ?? null)}`} scope={route.scope} criteria={route.criteria} onOpenTask={openRow} source={sources.savedFilters} arc={sources.arc} />;
    }
    if (route.kind === "arcProjects" && catalog && sources.arc) return <CatalogPage key={`${route.epics ? "epics" : ""}/${route.project ?? ""}/${route.epic ?? ""}`} route={route} source={sources.arc} openTask={openRow} />;
    if (route.kind === "arcProjects") return <Projects source={sources.arc} />;
    if (route.kind === "arcTodos") return <Todos source={sources.todos} />;
    if (route.kind === "arcTask") {
        if (sources.arc) return <ArcTaskPage key={route.taskId} taskRef={route.taskId} source={sources.arc} onOpenTask={onOpenTask} />;
        return <div className="arc-page-scroll">
            <main className="arc-page">
                <h1>Task</h1>
                <div className="arc-empty" role="status">Task data is not loaded.</div>
            </main>
        </div>;
    }
    return null;
}

interface ArcViewProps extends ArcRoutesProps {
    readonly visit?: (route: ArcListRoute) => void;
    readonly openFromHome?: ArcOpenTasks;
    readonly savedFocus: RefObject<boolean>;
}

// One Arc page, with the task view links that belong to its route.
function ArcView({ openFromHome, savedFocus, ...page }: ArcViewProps) {
    const { route, sources, openRow, onOpenTasks } = page;
    if (route.kind === "arcHome") {
        return <ArcRoutes {...page} {...(openFromHome ? { onOpenTasks: openFromHome } : {})} />;
    }
    const queue = route.kind === "arcTasks" && route.queue === true;
    const navigation = route.kind === "arcTasks" && onOpenTasks ? {
        recent: route.recent ?? (route.savedFilterId === undefined && !route.scope && !route.criteria && !route.showSaved),
        savedId: route.savedFilterId,
        showSaved: !route.recent && route.showSaved,
        scope: route.scope,
        savedFocus,
        open: onOpenTasks,
    } : undefined;
    return <TaskViewNavigationContext.Provider value={navigation}>
        {queue && sources.arc ? <QueuePage source={sources.arc} onOpenTask={openRow} /> : <ArcRoutes {...page} />}
    </TaskViewNavigationContext.Provider>;
}

type ArcPageKey = ArcTabId | "Filtered tasks" | "Epic from Epics" | "Project" | "Epic from project";

// A filtered task list, a project and an epic are each apart from the list they open from,
// so opening one leaves that list as it was.
function pageKey(route: ArcListRoute): ArcPageKey {
    const tab = currentTabId(route);
    if (route.kind === "arcTasks" && (route.savedFilterId !== undefined || route.criteria !== undefined || route.scope !== undefined)) return "Filtered tasks";
    if (route.kind === "arcProjects" && route.epic !== undefined) return route.epics ? "Epic from Epics" : "Epic from project";
    if (route.kind === "arcProjects" && route.project !== undefined) return "Project";
    return tab;
}

// Coming back to a page drops the ones opened from it, so opening them again reads them fresh.
const pagesBelow: Partial<Record<ArcPageKey, readonly ArcPageKey[]>> = {
    Epics: ["Epic from Epics"],
    Projects: ["Project", "Epic from project"],
    Project: ["Epic from project"],
};

// Every Arc page visited here stays mounted, so its filters and scroll position survive a visit to another tab.
function useKeptRoutes(route: ArcListRoute | undefined): readonly (readonly [ArcPageKey, ArcListRoute])[] {
    const kept = useRef(new Map<ArcPageKey, ArcListRoute>());
    if (route !== undefined) {
        const page = pageKey(route);
        for (const below of pagesBelow[page] ?? []) kept.current.delete(below);
        kept.current.set(page, route);
    }
    return [...kept.current];
}

interface KeptPageProps {
    readonly shown: boolean;
    // Where the page's button goes while it is shown.
    readonly slot: HTMLElement | null;
    readonly children: ReactNode;
}

// A page off screen keeps its state but stops reading from the host until it is shown again.
function KeptPage({ shown, slot, children }: KeptPageProps) {
    const [state] = useState(() => createShownState(shown));
    useLayoutEffect(() => state.set(shown), [state, shown]);
    return <ArcPageShownContext.Provider value={state}>
        <ArcHeaderSlot.Provider value={shown ? slot : null}>
            <div className="arc-frame-view" hidden={!shown}>{children}</div>
        </ArcHeaderSlot.Provider>
    </ArcPageShownContext.Provider>;
}

export interface ArcShellPageProps {
    readonly route: Route;
    readonly onOpenTask: (id: string) => void;
    readonly onOpenTasks?: ArcOpenTasks;
    readonly taskPreview?: TaskPreviewTarget;
    // A new number starts the task lists over with the route's own filter.
    readonly taskListRevision?: number;
    // False for an Arc list shown beside something else, such as in the right pane.
    readonly fullPage?: boolean;
    // Moves the current window tab to an Arc list route.
    readonly visit?: (route: ArcListRoute) => void;
    // Shows the health assessment and its controls on Home. Off unless given.
    readonly homeAssessment?: boolean;
}

export function ArcShellPage({ route, onOpenTask, onOpenTasks, taskPreview, taskListRevision = 0, visit, fullPage = true, homeAssessment = false }: ArcShellPageProps) {
    const sources = useArcSources();
    const availability = sources.availability;
    const starting = useContext(ViewEnvContext)?.connection.phase === "starting";
    const [readySource, setReadySource] = useState<ArcSource>();
    const homeSettings = useHomeSettings(window.veraDesktop);
    const openRow = useTaskOpening({ onOpenTask, ...(taskPreview ? { taskPreview } : {}), openInRightPane: homeSettings.settings.openInRightPane });
    const pendingFocus = useRef<{ id: string; active: Element | null } | null>(null);
    const savedFocus = useRef(false);
    const [filteredRevision, setFilteredRevision] = useState(0);
    // Home restarts the filtered list, since its filter may have been changed or cleared after an earlier visit.
    const openFromHome: ArcOpenTasks | undefined = visit && ((id, criteria) => {
        setFilteredRevision((value) => value + 1);
        visit({ kind: "arcTasks", savedFilterId: id, criteria });
    });
    const destination = useRef<HTMLDivElement>(null);
    useLayoutEffect(() => {
        const pending = pendingFocus.current;
        if (!pending || route.kind !== "arcTask") return;
        pendingFocus.current = null;
        if (route.taskId !== pending.id) return;
        const active = document.activeElement;
        if (active === pending.active || (active === document.body && !pending.active?.isConnected)) {
            const main = destination.current?.querySelector<HTMLElement>("main");
            if (main) {
                main.tabIndex = -1;
                main.focus();
            }
        }
    }, [route]);
    useEffect(() => {
        if (availability?.state === "ready") setReadySource(sources.arc);
    }, [availability?.state, sources.arc]);
    const waiting = sources.arc !== undefined && availability?.state !== "ready";
    const retainRoute = !waiting || readySource === sources.arc;
    const reason = !starting && availability?.state === "unavailable" ? availability.reason : undefined;
    const paneSwitch: ArcPaneSwitch | undefined = taskPreview ? {
        on: homeSettings.settings.openInRightPane,
        toggle: () => homeSettings.update({ ...homeSettings.settings, openInRightPane: !homeSettings.settings.openInRightPane }),
    } : undefined;
    const label = route.kind === "arcHome" ? "Home" : route.kind === "arcTasks" ? "Tasks" : route.kind === "arcProjects" ? (route.epics === true ? "Epics" : "Projects")
        : route.kind === "arcTodos" ? "Todos" : "Task";
    const listRoute = isArcListRoute(route) ? route : undefined;
    const pending = route.kind === "arcTask" ? "Task data is not loaded."
        : route.kind === "arcTasks" && route.savedFilterId !== undefined ? "Loading saved filter..."
            : `${label} not loaded.`;
    const keptRoutes = useKeptRoutes(listRoute);
    const waitingPage = waiting ? <div className="arc-page-scroll"><main className="arc-page">
        {listRoute ? null : <h1>{label}</h1>}
        <div className="arc-empty" role={reason ? "alert" : "status"}>
            {starting ? "Starting the host..." : reason ?? pending}
        </div>
    </main></div> : null;
    const view = (shown: Route, onNewTask?: (title?: string) => void) => <ArcView route={shown} savedFocus={savedFocus} sources={sources} openRow={openRow} onOpenTask={onOpenTask}
        homeSettings={homeSettings} homeAssessment={homeAssessment} {...(onOpenTasks ? { onOpenTasks } : {})} {...(openFromHome ? { openFromHome } : {})} {...(onNewTask ? { onNewTask } : {})} />;
    const pageInstance = (page: ArcPageKey, kept: ArcListRoute) => {
        if (page === "Filtered tasks") return `${page}/${taskListRevision}/${filteredRevision}`;
        return kept.kind === "arcTasks" ? `${page}/${taskListRevision}` : page;
    };
    return <ArcDesktopProvider><ArcCreatedTaskContext.Provider value={(id, focus) => {
        pendingFocus.current = focus ? { id, active: document.activeElement } : null;
        onOpenTask(id);
    }}><div className="arc-desktop" style={{ display: "contents" }}>
        {sources.storeRecreatedAt ? <div className="session-notice session-notice-warning" role="status">
            <span>The Arc store was missing. A new empty store was created at {sources.storeRecreatedAt}.</span>{" "}
            <button type="button" className="ghost-btn" onClick={sources.dismissStoreNotice}>Dismiss</button>
        </div> : null}
        {listRoute ? <ArcFrame route={listRoute} fullPage={fullPage} {...(visit ? { visit } : {})} createSource={sources.arc?.taskCreate}
            {...(paneSwitch ? { paneSwitch } : {})}>
            {(openNewTask, slot) => <>
                {waitingPage}
                {retainRoute ? keptRoutes.map(([page, kept]) => <KeptPage key={pageInstance(page, kept)} shown={!waiting && page === pageKey(listRoute)} slot={slot}>
                    {view(kept, openNewTask)}
                </KeptPage>) : null}
            </>}
        </ArcFrame> : <>
            {waitingPage}
            {retainRoute ? <div hidden={waiting} style={waiting ? undefined : { display: "contents" }}>
                <div ref={destination} style={{ display: "contents" }}>{view(route)}</div>
            </div> : null}
        </>}
    </div></ArcCreatedTaskContext.Provider></ArcDesktopProvider>;
}
