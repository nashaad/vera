import { memo, useCallback, useMemo, useRef, useState, type MouseEvent } from "react";

import { PROJECT_ROW_DELETE, PROJECT_ROW_ICON, PROJECT_ROW_RENAME, projectRowMenu } from "../commands/project-row-menu.ts";
import { PROJECT_COMMANDS } from "../commands/session-window-commands.ts";
import { acceleratorKeys } from "../commands/keys.ts";
import { ChevronRightIcon, MoreIcon, PinIcon, PinOffIcon, PlusIcon } from "../components/Icons.tsx";
import { useRouter } from "../pages/router.tsx";
import type { ProjectSessionRef, ProjectSummary } from "../protocol/projects.ts";
import { relativeTime, type SessionRow, type SessionStatus } from "../protocol/sessions.ts";
import type { SavedSessionTags, SessionIcon as ChosenIcon } from "../protocol/session-tags.ts";
import { SessionIcon } from "../session/SessionIcon.tsx";
import { generatedSessionGlyph } from "../session/session-glyphs.ts";
import { SessionIconPicker } from "../session/SessionIconPicker.tsx";
import { setSessionTagIcon } from "../state/useSessionTags.ts";
import type { WorkDetails } from "../state/useWorkDetails.ts";
import { ContextMenu } from "../workbench/ContextMenu.tsx";
import { useWorkbench } from "../workbench/context.tsx";
import { RenameProjectDialog } from "./RenameProjectDialog.tsx";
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
    readonly tags: SavedSessionTags;
    readonly expanded: ReadonlySet<string>;
    readonly threadLimits: ReadonlyMap<string, number>;
    readonly shortcutSlots?: ReadonlyMap<string, number>;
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
                <span className="project-thread-tail" aria-hidden="true" />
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

function sameIcon(prev: ChosenIcon, next: ChosenIcon): boolean {
    if (prev === next) return true;
    if (prev.kind === "emoji") return next.kind === "emoji" && prev.emoji === next.emoji;
    return next.kind === "glyph" && prev.glyph === next.glyph && prev.color === next.color;
}

export function sameProjectRow(prev: ProjectRowProps, next: ProjectRowProps): boolean {
    if (prev.project !== next.project) return false;
    if (!sameIcon(prev.icon, next.icon)) return false;
    if (prev.onOpenIconPicker !== next.onOpenIconPicker) return false;
    const id = prev.project.id;
    if (prev.expanded.has(id) !== next.expanded.has(id)) return false;
    if (prev.pinned.includes(id) !== next.pinned.includes(id)) return false;
    if (prev.shortcutSlots?.get(`project:${id}`) !== next.shortcutSlots?.get(`project:${id}`)) return false;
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

function ProjectRowView({ project, icon, onOpenIconPicker, ...props }: ProjectRowProps) {
    const { route } = useRouter();
    const { run } = useWorkbench();
    const rowRef = useRef<HTMLButtonElement>(null);
    const [menu, setMenu] = useState<{ readonly x: number; readonly y: number }>();
    const [renaming, setRenaming] = useState(false);
    const sessions = project.sessions;
    const rows = useMemo(() => projectRowMap(project, props.rows, props.details), [project, sessions, props.rows, props.details]);
    const threads = projectThreads(project);
    const coordinator = projectCoordinator(project);
    const open = props.expanded.has(project.id);
    const pinned = props.pinned.includes(project.id);
    const status = projectStatus(project, rows);
    const active = route.kind === "session" && (coordinator?.id === route.agentId || threads.some((thread) => thread.id === route.agentId));
    const shortcutSlot = props.shortcutSlots?.get(`project:${project.id}`);
    const label = [project.title, statusLabel(status)].filter((part) => part !== undefined).join(", ");
    const limit = props.threadLimits.get(project.id) ?? PROJECT_THREAD_PAGE;
    const shown = threads.slice(0, limit).map((ref) => projectThread(ref, rows));
    const more = (event: MouseEvent<HTMLButtonElement>): void => {
        const box = event.currentTarget.getBoundingClientRect();
        setMenu({ x: box.left, y: box.bottom });
    };
    const runMenu = (command: string): void => {
        if (command === PROJECT_ROW_ICON && rowRef.current !== null) onOpenIconPicker(project.id, rowRef.current);
        if (command === PROJECT_ROW_RENAME) setRenaming(true);
        if (command === PROJECT_ROW_DELETE) {
            run(PROJECT_COMMANDS.delete, { id: project.id, title: project.title, sessionCount: project.session_count });
        }
    };
    return (
        <li className="session-item project-item" data-nested="false" data-depth="0" data-last="false">
            <div className="session-line" data-shortcut-slot={shortcutSlot}>
                <button
                    type="button"
                    ref={rowRef}
                    className="session-row project-row"
                    data-project={project.id}
                    data-status={status}
                    data-active={active}
                    aria-current={active ? "page" : undefined}
                    aria-label={label}
                    title={coordinator === undefined ? `${project.title}, no coordinator` : project.title}
                    onClick={() => props.onOpenProject(project)}
                >
                    <SessionIcon sessionId={project.id} subagent={false} icon={icon} className="session-row-icon" />
                    <span className="session-name">{project.title}</span>
                </button>
                <span className="session-line-spacer" />
                <span className="session-more-slot">
                    <button
                        type="button"
                        className="session-more project-more"
                        aria-label={`${project.title} menu`}
                        aria-haspopup="menu"
                        title="Project menu"
                        onClick={more}
                    >
                        <MoreIcon />
                    </button>
                </span>
                <StatusMark status={status} />
                {status === "idle" ? <span className="session-time">{relativeTime(project.updated_at, props.now)}</span> : null}
                {shortcutSlot === undefined ? null : (
                    <kbd className="session-shortcut" aria-hidden="true">
                        {acceleratorKeys(`CmdOrCtrl+${shortcutSlot}`, window.veraDesktop?.platform ?? "darwin").join("")}
                    </kbd>
                )}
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
            {menu === undefined ? null : (
                <ContextMenu
                    x={menu.x}
                    y={menu.y}
                    entries={projectRowMenu()}
                    onRun={runMenu}
                    onClose={() => setMenu(undefined)}
                />
            )}
            {renaming ? <RenameProjectDialog project={project} onClose={() => setRenaming(false)} /> : null}
        </li>
    );
}

export const ProjectRow = memo(ProjectRowView, sameProjectRow);

interface ProjectRowProps extends Omit<ProjectsViewProps, "tags" | "projects"> {
    readonly project: ProjectSummary;
    readonly icon: ChosenIcon;
    readonly onOpenIconPicker: (id: string, anchor: HTMLElement) => void;
}

interface ProjectRowsProps extends ProjectsViewProps {
    readonly projects: readonly ProjectSummary[];
}

function ProjectRows({ projects, tags, ...props }: ProjectRowsProps) {
    const [picker, setPicker] = useState<{ readonly id: string; readonly anchor: HTMLElement }>();
    const openPicker = useCallback((id: string, anchor: HTMLElement) => setPicker({ id, anchor }), []);
    const closePicker = useCallback(() => setPicker(undefined), []);
    return (
        <>
            <ul className="session-list project-list">
                {projects.map((project) => {
                    const tag = Object.hasOwn(tags.sessions, project.id) ? tags.sessions[project.id] : undefined;
                    return (
                        <ProjectRow
                            key={project.id}
                            {...props}
                            project={project}
                            icon={tag?.icon ?? generatedSessionGlyph(project.id)}
                            onOpenIconPicker={openPicker}
                        />
                    );
                })}
            </ul>
            {picker === undefined ? null : (
                <SessionIconPicker
                    anchor={picker.anchor}
                    recent={tags.recent}
                    label="Change icon"
                    onPick={(icon) => {
                        setSessionTagIcon(picker.id, icon);
                        setPicker(undefined);
                    }}
                    onClose={closePicker}
                />
            )}
        </>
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
    readonly onNewProject?: () => void;
}

export function ProjectsGroup(props: ProjectsGroupProps) {
    const projects = props.state.projects.filter((project) => !props.pinned.includes(project.id));
    const more = canShowMoreProjects(props.state);
    const capped = projectListCapped(props.state);
    if (projects.length === 0 && !more && props.onNewProject === undefined) return null;
    return (
        <section className="session-group" data-group="projects" data-kind="projects" data-open={!props.collapsed}>
            <div className="group-head" data-kind="projects">
                <button type="button" className="group-title" data-kind="projects" onClick={props.onToggleCollapsed}>Projects</button>
                <button
                    type="button"
                    className="group-disclose"
                    aria-label={props.collapsed ? "Expand Projects" : "Collapse Projects"}
                    aria-expanded={!props.collapsed}
                    onClick={props.onToggleCollapsed}
                >
                    <ChevronRightIcon className="group-chevron" />
                </button>
                {props.onNewProject === undefined ? null : (
                    <button
                        type="button"
                        className="icon-button project-new-button"
                        aria-label="New project"
                        title="New project"
                        onClick={props.onNewProject}
                    >
                        <PlusIcon />
                    </button>
                )}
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
