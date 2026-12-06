import { ChevronRightIcon, PinIcon, PinOffIcon, ProjectIcon } from "../components/Icons.tsx";
import { useRouter } from "../pages/router.tsx";
import type { ProjectSessionRef, ProjectSummary } from "../protocol/projects.ts";
import { relativeTime, type SessionRow, type SessionStatus } from "../protocol/sessions.ts";
import { canShowMoreProjects, showMoreProjects, type ProjectsState } from "./store.ts";
import { projectCoordinator, projectStatus, projectThread, projectThreads, PROJECT_THREAD_PAGE, type ProjectThread } from "./threadRows.ts";

export interface ProjectsViewProps {
    readonly projects: readonly ProjectSummary[];
    readonly rows: ReadonlyMap<string, SessionRow>;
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

function ProjectRow({ project, ...props }: ProjectsViewProps & { readonly project: ProjectSummary }) {
    const { route } = useRouter();
    const threads = projectThreads(project);
    const coordinator = projectCoordinator(project);
    const open = props.expanded.has(project.id);
    const pinned = props.pinned.includes(project.id);
    const status = projectStatus(project, props.rows);
    const active = route.kind === "session" && (coordinator?.id === route.agentId || threads.some((thread) => thread.id === route.agentId));
    const label = [project.title, statusLabel(status)].filter((part) => part !== undefined).join(", ");
    const limit = props.threadLimits.get(project.id) ?? PROJECT_THREAD_PAGE;
    const shown = threads.slice(0, limit).map((ref) => projectThread(ref, props.rows));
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
    if (projects.length === 0 && !more) return null;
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
                    ) : null}
                </>
            )}
        </section>
    );
}
