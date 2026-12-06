import { memo, useMemo } from "react";

import { ChevronRightIcon, PinIcon, PinOffIcon, ProjectIcon } from "../components/Icons.tsx";
import { useRouter } from "../pages/router.tsx";
import type { ProjectSessionRef, ProjectSummary } from "../protocol/projects.ts";
import { relativeTime, type SessionRow, type SessionStatus } from "../protocol/sessions.ts";
import type { WorkDetails } from "../state/useWorkDetails.ts";
import { canShowMoreProjects, MAX_PROJECTS, projectListCapped, showMoreProjects, type ProjectsState } from "./store.ts";
import { projectCoordinator, projectRowFor, projectStatus, projectThread, projectThreads, PROJECT_THREAD_PAGE, type ProjectRowLookup, type ProjectThread } from "./threadRows.ts";

export interface ProjectsViewProps {
    readonly projects: readonly ProjectSummary[];
    readonly rows: ProjectRowLookup;
    // Names read once for sessions outside the loaded sidebar rows.
    readonly details?: WorkDetails;
    readonly now: number;
    readonly pinned: readonly string[];
    // Pinned rows in pin order, including rows read by id outside the loaded pages.
    readonly pinnedProjects: readonly ProjectSummary[];
    readonly expanded: ReadonlySet<string>;
    readonly threadLimits: ReadonlyMap<string, number>;
    readonly onToggleProject: (id: string) => void;
    readonly onShowThreads: (id: string) => void;
    readonly onOpenProject: (project: ProjectSummary) => void;
    readonly onOpenThread: (project: ProjectSummary, thread: ProjectSessionRef) => void;
    readonly onTogglePin: (id: string) => void;
}

function statusLabel(status: SessionStatus): string | undefined {
    if (status === "waiting") return "Waiting on you";
    if (status === "working") return "Working";
    return undefined;
}

function StatusMark({ status }: { readonly status: SessionStatus }) {
    if (status === "working") return <span className="session-spinner" role="img" aria-label="Working" />;
    if (status === "waiting") return <span className="session-dot" data-running="true" role="img" aria-label="Waiting on you" />;
    return null;
}

function ThreadRow({ thread, project, now, onOpen }: { readonly thread: ProjectThread; readonly project: ProjectSummary; readonly now: number; readonly onOpen: (project: ProjectSummary, thread: ProjectSessionRef) => void }) {
    const { route } = useRouter();
    const active = route.kind === "session" && route.agentId === thread.ref.id;
    const label = [thread.name, statusLabel(thread.status)].filter((part) => part !== undefined).join(", ");
    return (
        <li className="session-item project-thread" data-nested="true" data-depth="1" data-last="true">
            <div className="session-line">
                <button
                    type="button"
                    className="session-row"
                    data-session={thread.ref.id}
                    data-live={thread.live}
                    data-status={thread.status}
                    data-nested="true"
                    data-active={active}
                    aria-current={active ? "page" : undefined}
                    aria-label={label}
                    title={thread.name}
                    onClick={() => onOpen(project, thread.ref)}
                >
                    <span className="session-name" data-project-thread="true">{thread.name}</span>
                </button>
                <span className="session-line-spacer" />
                <StatusMark status={thread.status} />
                {thread.status === "waiting" || thread.status === "working" ? null : (
                    <span className="session-time">{relativeTime(thread.updatedAt, now)}</span>
                )}
            </div>
        </li>
    );
}

function projectRowMap(project: ProjectSummary, rows: ProjectRowLookup, details: WorkDetails | undefined): ReadonlyMap<string, SessionRow> {
    const result = new Map<string, SessionRow>();
    for (const session of project.sessions ?? []) {
        const row = projectRowFor(session.id, rows, details);
        if (row !== undefined) result.set(session.id, row);
    }
    return result;
}

function timeKey(project: ProjectSummary, rows: ProjectRowLookup, details: WorkDetails | undefined, now: number, limit: number): string {
    const parts = [relativeTime(project.updated_at, now)];
    for (const thread of projectThreads(project).slice(0, limit)) {
        const row = rows.get(thread.id);
        parts.push(relativeTime(row !== undefined ? row.updatedAt : details?.[thread.id]?.updated_at, now));
    }
    return parts.join("\u0000");
}

export function sameProjectRow(prev: ProjectsViewProps & { readonly project: ProjectSummary }, next: ProjectsViewProps & { readonly project: ProjectSummary }): boolean {
    if (prev.project !== next.project) return false;
    const id = prev.project.id;
    if (prev.expanded.has(id) !== next.expanded.has(id)) return false;
    if (prev.pinned.includes(id) !== next.pinned.includes(id)) return false;
    const limit = prev.threadLimits.get(id) ?? PROJECT_THREAD_PAGE;
    if (limit !== (next.threadLimits.get(id) ?? PROJECT_THREAD_PAGE)) return false;
    if (prev.onToggleProject !== next.onToggleProject
        || prev.onShowThreads !== next.onShowThreads
        || prev.onOpenProject !== next.onOpenProject
        || prev.onOpenThread !== next.onOpenThread
        || prev.onTogglePin !== next.onTogglePin) return false;
    for (const session of prev.project.sessions ?? []) {
        if (prev.rows.get(session.id) !== next.rows.get(session.id)) return false;
        if (prev.details?.[session.id] !== next.details?.[session.id]) return false;
    }
    return timeKey(prev.project, prev.rows, prev.details, prev.now, limit)
        === timeKey(next.project, next.rows, next.details, next.now, limit);
}

function ProjectRowView({ project, ...props }: ProjectsViewProps & { readonly project: ProjectSummary }) {
    const { route } = useRouter();
    const sessions = project.sessions;
    const rows = useMemo(() => projectRowMap(project, props.rows, props.details), [project, sessions, props.rows, props.details]);
    const threads = projectThreads(project);
    const coordinator = projectCoordinator(project);
    const open = props.expanded.has(project.id);
    const pinned = props.pinned.includes(project.id);
    const status = projectStatus(project, rows);
    const active = route.kind === "session" && (coordinator?.id === route.agentId || threads.some((thread) => thread.id === route.agentId));
    const label = [project.title, statusLabel(status)].filter((part) => part !== undefined).join(", ");
    const limit = props.threadLimits.get(project.id) ?? PROJECT_THREAD_PAGE;
    const shown = threads.slice(0, limit).map((ref) => projectThread(ref, rows));
    return (
        <li className="session-item project-item" data-nested="false" data-depth="0" data-last="false">
            <div className="session-line">
                {threads.length === 0 ? <span className="project-fold-slot" aria-hidden="true" /> : (
                    <button
                        type="button"
                        className="session-fold project-fold"
                        aria-label={`${open ? "Collapse" : "Expand"} ${project.title} threads, ${threads.length}`}
                        aria-expanded={open}
                        title={open ? "Hide threads" : "Show threads"}
                        onClick={() => props.onToggleProject(project.id)}
                    >
                        <ChevronRightIcon className="session-fold-icon" />
                    </button>
                )}
                <button
                    type="button"
                    className="session-row project-row"
                    data-project={project.id}
                    data-status={status}
                    data-active={active}
                    aria-current={active ? "page" : undefined}
                    aria-label={label}
                    title={coordinator === undefined ? `${project.title}, no coordinator` : project.title}
                    onClick={() => {
                        if (coordinator !== undefined) props.onOpenProject(project);
                    }}
                >
                    <ProjectIcon className="session-row-icon" />
                    <span className="session-name">{project.title}</span>
                </button>
                <span className="session-line-spacer" />
                <StatusMark status={status} />
                {status === "idle" ? <span className="session-time">{relativeTime(project.updated_at, props.now)}</span> : null}
                <span className="session-more-slot" />
                <button
                    type="button"
                    className="session-pin project-pin"
                    data-project-pin={project.id}
                    data-pinned={pinned}
                    aria-label={pinned ? `Unpin ${project.title}` : `Pin ${project.title}`}
                    aria-pressed={pinned}
                    title={pinned ? "Unpin project" : "Pin project"}
                    onClick={() => props.onTogglePin(project.id)}
                >
                    {pinned ? <PinOffIcon /> : <PinIcon />}
                </button>
            </div>
            {open && threads.length > 0 ? (
                <ul className="session-list project-thread-list">
                    {shown.map((thread) => (
                        <ThreadRow
                            key={thread.ref.id}
                            thread={thread}
                            project={project}
                            now={props.now}
                            onOpen={props.onOpenThread}
                        />
                    ))}
                    {threads.length > limit ? (
                        <li className="project-threads-more">
                            <button type="button" className="sessions-show-more" onClick={() => props.onShowThreads(project.id)}>Show more</button>
                        </li>
                    ) : null}
                </ul>
            ) : null}
        </li>
    );
}

export const ProjectRow = memo(ProjectRowView, sameProjectRow);

function ProjectRows(props: ProjectsViewProps) {
    return (
        <ul className="session-list project-list">
            {props.projects.map((project) => <ProjectRow key={project.id} project={project} {...props} />)}
        </ul>
    );
}

export function PinnedProjects(props: ProjectsViewProps) {
    if (props.pinnedProjects.length === 0) return null;
    return <ProjectRows {...props} projects={props.pinnedProjects} />;
}

export function PinnedProjectsSection(props: ProjectsViewProps) {
    if (props.pinnedProjects.length === 0) return null;
    return (
        <section className="session-group" data-group="pinned" data-kind="pinned" data-open="true">
            <div className="group-head" data-kind="pinned">
                <span className="group-title" data-kind="pinned">Pinned</span>
            </div>
            <ProjectRows {...props} projects={props.pinnedProjects} />
        </section>
    );
}

export interface ProjectsGroupProps extends ProjectsViewProps {
    readonly state: ProjectsState;
    readonly collapsed: boolean;
    readonly onToggleCollapsed: () => void;
}

export function ProjectsGroup(props: ProjectsGroupProps) {
    const projects = props.state.projects.filter((project) => !props.pinned.includes(project.id));
    const more = canShowMoreProjects(props.state);
    const capped = projectListCapped(props.state);
    if (projects.length === 0 && !more && !capped) return null;
    return (
        <section className="session-group" data-group="projects" data-kind="projects" data-open={!props.collapsed}>
            <div className="group-head" data-kind="projects">
                <button
                    type="button"
                    className="group-disclose"
                    aria-label={props.collapsed ? "Expand Projects" : "Collapse Projects"}
                    aria-expanded={!props.collapsed}
                    onClick={props.onToggleCollapsed}
                >
                    <ChevronRightIcon className="group-chevron" />
                </button>
                <button type="button" className="group-title" data-kind="projects" onClick={props.onToggleCollapsed}>Projects</button>
            </div>
            {props.collapsed ? null : (
                <>
                    <ProjectRows {...props} projects={projects} />
                    {more ? (
                        <button type="button" className="sessions-show-more" onClick={showMoreProjects}>Show more</button>
                    ) : capped ? (
                        <p className="view-note project-list-note" data-project-cap="true">
                            {`Showing the ${MAX_PROJECTS} most recently updated of ${props.state.total} projects`}
                        </p>
                    ) : null}
                </>
            )}
        </section>
    );
}
