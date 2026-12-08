import { useEffect, useRef, useState, type ReactNode } from "react";

import { SearchIcon } from "../../components/Icons.tsx";
import { ArcBoard, type ArcBoardBinding } from "./ArcBoard.tsx";
import { ArcDisplay } from "./ArcDisplay.tsx";
import { useArcDesktop } from "./ArcDesktop.tsx";
import { ArcList, ArcPlaceFilter, arcDate, arcPlaces } from "./ArcList.tsx";
import { ArcNewProjectForm } from "./NewProjectForm.tsx";
import { ScopedTaskLink } from "./ScopedTaskLink.tsx";
import { ProjectEpics, type ProjectEpicsSource } from "./ProjectEpics.tsx";
import type { ArcProjectCreateSource } from "./create-source.ts";
import type { ArcSource } from "./arc-source.ts";
import { arcDataMessage } from "./data-state.ts";
import type { ArcData, ArcDisplaySettings, ArcProjectCard } from "./types.ts";
import { useArchiveNotice } from "./use-archive-notice.ts";

const PROJECT_STATUS_LABELS: Readonly<Record<string, string>> = {
    planned: "Planned",
    in_progress: "In progress",
    completed: "Completed",
};

export interface ArcProjectsPageProps<Key, Filter, Query> {
    readonly rows: ArcData<readonly ArcProjectCard[]>;
    readonly placePicker?: ReactNode;
    readonly alwaysShowPlace?: boolean;
    readonly display: ArcDisplaySettings;
    readonly onDisplayChange: (value: ArcDisplaySettings) => void;
    readonly board?: ArcBoardBinding<Key, ArcProjectCard, Filter, Query>;
    readonly listPagination?: ReactNode;
    readonly onNewProject?: () => void;
    readonly createSource?: ArcProjectCreateSource;
    readonly onRefreshProjects?: () => void;
    readonly onCheckProjects?: (signal: AbortSignal) => Promise<string>;
    readonly queryUnavailableReason?: string;
    readonly boardUnavailableReason?: string;
    readonly epicSource?: ProjectEpicsSource;
    readonly archiveLookup?: Pick<ArcSource, "getEpic" | "getProject">;
}

export function finishArcProjectCreate(
    name: string,
    close: () => void,
    confirm: (name: string) => void,
    refresh: () => void,
): void {
    close();
    confirm(name);
    refresh();
}

export interface ArcProjectConfirmationProps {
    readonly name: string;
    readonly onDismiss: () => void;
}

export function ArcProjectConfirmation({ name, onDismiss }: ArcProjectConfirmationProps) {
    return <p className="arc-meta arc-create-confirmation" role="status">
        <span title={name}>Project created: {name}.</span>
        <button
            type="button"
            className="ghost-btn"
            aria-label="Dismiss project confirmation"
            onClick={onDismiss}
        >
            Dismiss
        </button>
    </p>;
}

interface ProjectCardProps {
    readonly row: ArcProjectCard;
    readonly display: ArcDisplaySettings;
    readonly alwaysShowPlace?: boolean;
    readonly epicSource?: ProjectEpicsSource;
}

function ProjectCard({ row, display, alwaysShowPlace, epicSource }: ProjectCardProps) {
    const show = (property: typeof display.properties[number]): boolean => display.properties.includes(property);
    const progress = row.progress.state === "ready" ? row.progress.value : undefined;
    const validProgress = progress !== undefined && Number.isSafeInteger(progress.totalTasks) && Number.isSafeInteger(progress.doneTasks)
        && progress.totalTasks >= 0 && progress.doneTasks >= 0 && progress.doneTasks <= progress.totalTasks;
    let progressContent: ReactNode;
    if (row.progress.state !== "ready") {
        progressContent = <p className="arc-meta" role={row.progress.state === "failed" ? "alert" : "status"}>
            {arcDataMessage(row.progress, "Progress")}
        </p>;
    } else if (!validProgress || progress === undefined) {
        progressContent = <p className="arc-meta" role="alert">Progress data is invalid.</p>;
    } else {
        progressContent = <div className="arc-progress">
            <progress className="arc-progress-track" aria-label={`${row.title} progress`} value={progress.doneTasks} max={progress.totalTasks || 1} />
            <span>{progress.doneTasks}/{progress.totalTasks}</span>
        </div>;
    }
    return <article className="arc-project-card" data-arc-project={row.id}>
        <h3><ScopedTaskLink scope={{ project: Number(row.id), projectName: row.title }}>{row.title}</ScopedTaskLink></h3>
        <span className="arc-state-label" data-status={row.status}>{PROJECT_STATUS_LABELS[row.status] ?? row.status}</span>
        {show("summary") ? <p>{row.summary}</p> : null}
        {show("progress") ? progressContent : null}
        <div className="arc-meta">
            {show("target") && row.targetAt !== undefined ? <span>Target {arcDate(row.targetAt)}</span> : null}
            {alwaysShowPlace || show("place") ? <span>{row.place}</span> : null}
        </div>
        {epicSource ? <ProjectEpics project={row.id} projectName={row.title} source={epicSource} /> : null}
    </article>;
}

export function ArcProjectsPage<Key, Filter, Query>({
    rows, display, onDisplayChange, board, listPagination, onNewProject, createSource, onRefreshProjects, onCheckProjects,
    queryUnavailableReason, boardUnavailableReason, placePicker, alwaysShowPlace, epicSource, archiveLookup,
}: ArcProjectsPageProps<Key, Filter, Query>) {
    const desktop = useArcDesktop();
    const [query, setQuery] = useState("");
    const [place, setPlace] = useState("");
    const [creating, setCreating] = useState(false);
    const [createdProject, setCreatedProject] = useState<string | null>(null);
    const newProject = useRef<HTMLButtonElement | null>(null);
    const pageRoot = useRef<HTMLDivElement | null>(null);
    const heading = useRef<HTMLHeadingElement | null>(null);
    const archiveNotice = useArchiveNotice(pageRoot, heading, archiveLookup);
    const submitFocus = useRef<{ moved: boolean; cleanup: () => void } | null>(null);
    const restoreFocus = useRef(false);
    useEffect(() => () => submitFocus.current?.cleanup(), []);
    useEffect(() => {
        if (!creating && restoreFocus.current) {
            restoreFocus.current = false;
            newProject.current?.focus();
        }
    }, [creating]);
    const boardRefresh = board ? () => board.controller.refreshNow() : undefined;
    const currentRefresh = onRefreshProjects ?? (display.layout === "board" ? boardRefresh : undefined);
    const refreshProjects = currentRefresh ?? boardRefresh;
    const createUnavailable = onNewProject !== undefined ? undefined : createSource === undefined
        ? "Creating projects is not available."
        : currentRefresh === undefined ? "Refreshing projects is not available." : undefined;
    const items = rows.state === "ready" ? rows.value : [];
    const unavailable = queryUnavailableReason ?? arcDataMessage(rows, "Projects") ?? "Search, filters, grouping and ordering are not available.";
    const groups = items.length ? [{ name: "Projects", items }] : [];
    const renderProject = (row: ArcProjectCard) => <ProjectCard row={row} display={display} alwaysShowPlace={alwaysShowPlace} epicSource={epicSource} />;
    const search = <input
        className={desktop ? undefined : "arc-search"}
        type="search"
        placeholder="Search projects"
        aria-label="Search projects"
        value={query}
        disabled={unavailable !== undefined}
        title={unavailable}
        onChange={(event) => setQuery(event.target.value)}
    />;
    let content: ReactNode;
    if (display.layout === "board" && board) {
        const groupLabel = (key: Key): string => {
            if (display.groupBy === "status" && typeof key === "string") {
                return PROJECT_STATUS_LABELS[key] ?? board.groupLabel(key);
            }
            return board.groupLabel(key);
        };
        content = <ArcBoard {...board} groupLabel={groupLabel} itemKey={(row) => row.id} renderCard={renderProject} hideSinglePage={desktop} />;
    } else if (display.layout === "board" || rows.state !== "ready") {
        const message = rows.state === "ready" ? "Board data is not loaded." : arcDataMessage(rows, "Projects");
        content = <div className="arc-empty" role={rows.state === "failed" ? "alert" : "status"}>{message}</div>;
    } else if (groups.length === 0) {
        content = <div className="arc-empty">No projects to show.</div>;
    } else {
        content = <ArcList groups={groups} layout="list" matchDisclosure={desktop} renderItem={renderProject} />;
    }
    return <div ref={pageRoot} className="arc-page-scroll">
        <main className="arc-page">
            <header className="arc-heading">
                <h1 ref={heading} tabIndex={-1}>Arc projects</h1>
                <div className="actions">
                    <ArcDisplay page="projects" value={display} onChange={onDisplayChange} queryUnavailableReason={unavailable} boardUnavailableReason={boardUnavailableReason} />
                    <button
                        ref={newProject}
                        type="button"
                        className="solid-btn"
                        disabled={createUnavailable !== undefined || creating}
                        title={createUnavailable}
                        onClick={() => {
                            if (onNewProject !== undefined) onNewProject();
                            else setCreating(true);
                        }}
                    >
                        New project
                    </button>
                </div>
            </header>
            {archiveNotice ? <p role="status">{archiveNotice}</p> : null}
            {createdProject !== null ? <ArcProjectConfirmation
                name={createdProject}
                onDismiss={() => setCreatedProject(null)}
            /> : null}
            {creating && createSource && refreshProjects ? <ArcNewProjectForm
                source={createSource}
                onSubmitStart={() => {
                    submitFocus.current?.cleanup();
                    const origin = document.activeElement;
                    const focus = { moved: false, cleanup: () => document.removeEventListener("focusin", onFocus) };
                    const onFocus = (event: FocusEvent) => { if (event.target !== origin) focus.moved = true; };
                    submitFocus.current = focus;
                    document.addEventListener("focusin", onFocus);
                }}
                onCreated={(project) => finishArcProjectCreate(
                    project.name,
                    () => {
                        restoreFocus.current = submitFocus.current?.moved === false;
                        submitFocus.current?.cleanup();
                        submitFocus.current = null;
                        setCreating(false);
                    },
                    setCreatedProject,
                    refreshProjects,
                )}
                onRefresh={(signal) => onCheckProjects ? onCheckProjects(signal) : refreshProjects()}
                onCancel={() => { submitFocus.current?.cleanup(); submitFocus.current = null; restoreFocus.current = true; setCreating(false); }}
            /> : null}
            <div className="arc-toolbar">
                {placePicker ?? <ArcPlaceFilter places={arcPlaces(items)} value={place} disabledReason={unavailable} onChange={setPlace} />}
                {desktop ? <label className="search-field arc-search"><SearchIcon />{search}</label> : search}
            </div>
            {rows.state === "ready" && unavailable !== undefined ? <p className="arc-meta">{unavailable}</p> : null}
            {content}
            {display.layout === "list" ? listPagination : null}
        </main>
    </div>;
}
