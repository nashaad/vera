import { CatalogNavigation, CatalogPage } from "./CatalogPage.tsx";
import { useContext, useEffect, useLayoutEffect, useRef, useState } from "react";

import { ViewEnvContext } from "../../views/env.tsx";

import type { Route, TaskScope } from "../routes.ts";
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
import type { ArcSource } from "./arc-source.ts";
import { ArcCreatedTaskContext } from "./create-focus.ts";
import { notifySavedFilters, type ArcSavedFilterSource } from "./saved-filters.ts";
import { openSavedTaskView, savedTaskInput, type OpenedSavedTaskView } from "./saved-task-view.ts";
import { useArcSources, type ArcSources } from "./sources.tsx";
import type { ArcDisplaySettings, ArcTodosPageSource } from "./types.ts";
import { useArcDisplay } from "./use-arc-display.ts";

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
        navigation?.open(savedFilter.id, undefined, true);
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
    const [state, setState] = useState<{ value?: OpenedSavedTaskView; name?: string; error?: string }>({});
    useEffect(() => {
        let current = true;
        if (source === undefined) {
            setState({ error: "Saved filters are not available." });
        } else {
            setState({});
            void source.getSavedFilter(id).then((saved) => {
                if (!current) return;
                if (saved === null) {
                    setState({ error: "Saved filter not found." });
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
    return <div className="arc-page-scroll">
        <main className="arc-page">
            <h1>Tasks</h1>
            <TaskViewNavigation />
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

function ArcRoutes({ route, sources, onOpenTask }: { readonly route: Route; readonly sources: ArcSources; readonly onOpenTask: (id: string) => void }) {
    const catalog = useContext(CatalogNavigation);
    if (route.kind === "arcTasks") {
        if (route.savedFilterId !== undefined) {
            return <SavedTasks key={route.savedFilterId} id={route.savedFilterId} source={sources.savedFilters} arc={sources.arc} onOpenTask={onOpenTask} />;
        }
        return <TasksView key={`${route.recent ?? "default"}/${route.scope?.project ?? ""}/${route.scope?.epic ?? ""}`} scope={route.scope} criteria={route.criteria} onOpenTask={onOpenTask} source={sources.savedFilters} arc={sources.arc} />;
    }
    if (route.kind === "arcProjects" && catalog && sources.arc) return <CatalogPage key={`${route.project ?? ""}/${route.epic ?? ""}`} route={route} source={sources.arc} openTask={onOpenTask} />;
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

export function ArcShellPage({ route, onOpenTask, onOpenTasks }: { readonly route: Route; readonly onOpenTask: (id: string) => void; readonly onOpenTasks?: (id?: number, criteria?: ArcTaskListOptions, showSaved?: boolean, recent?: boolean) => void }) {
    const sources = useArcSources();
    const availability = sources.availability;
    const starting = useContext(ViewEnvContext)?.connection.phase === "starting";
    const [readySource, setReadySource] = useState<ArcSource>();
    const [queue, setQueue] = useState(false);
    const queueRoute = route.kind === "arcTasks" ? JSON.stringify(route) : route.kind;
    useEffect(() => { setQueue(false); }, [queueRoute]);
    const pendingFocus = useRef<{ id: string; active: Element | null } | null>(null);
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
    const label = route.kind === "arcTasks" ? "Tasks" : route.kind === "arcProjects" ? "Projects"
        : route.kind === "arcTodos" ? "Todos" : "Task";
    const heading = route.kind === "arcProjects" ? "Arc projects" : label;
    const pending = route.kind === "arcTask" ? "Task data is not loaded."
        : route.kind === "arcTasks" && route.savedFilterId !== undefined ? "Loading saved filter..."
            : `${label} not loaded.`;
    return <ArcDesktopProvider><ArcCreatedTaskContext.Provider value={(id, focus) => {
        pendingFocus.current = focus ? { id, active: document.activeElement } : null;
        onOpenTask(id);
    }}><div className="arc-desktop" style={{ display: "contents" }}>
        {sources.storeRecreatedAt ? <div className="session-notice session-notice-warning" role="status">
            <span>The Arc store was missing. A new empty store was created at {sources.storeRecreatedAt}.</span>{" "}
            <button type="button" className="ghost-btn" onClick={sources.dismissStoreNotice}>Dismiss</button>
        </div> : null}
        {waiting ? <div className="arc-page-scroll"><main className="arc-page">
            <h1>{heading}</h1>
            <div className="arc-empty" role={reason ? "alert" : "status"}>
                {starting ? "Starting the host..." : reason ?? pending}
            </div>
        </main></div> : null}
        {retainRoute ? <div hidden={waiting} style={waiting ? undefined : { display: "contents" }}>
            <div ref={destination} style={{ display: "contents" }}>
                <TaskViewNavigationContext.Provider value={route.kind === "arcTasks" && onOpenTasks
                    ? { recent: route.recent ?? (route.savedFilterId === undefined && !route.scope && !route.criteria && !route.showSaved), savedId: route.savedFilterId, showSaved: !route.recent && (route.criteria !== undefined || route.showSaved), scope: route.scope, queue,
                        openQueue: sources.arc ? () => setQueue(true) : undefined,
                        open: (...args) => { setQueue(false); onOpenTasks(...args); } } : undefined}>
                    {queue && route.kind === "arcTasks" && sources.arc
                        ? <QueuePage source={sources.arc} onOpenTask={onOpenTask} />
                        : <ArcRoutes route={route} sources={sources} onOpenTask={onOpenTask} />}
                </TaskViewNavigationContext.Provider>
            </div>
        </div> : null}
    </div></ArcCreatedTaskContext.Provider></ArcDesktopProvider>;
}
