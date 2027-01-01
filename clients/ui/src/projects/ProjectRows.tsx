import { memo, useCallback, useLayoutEffect, useRef, useState, type MouseEvent, type RefObject } from "react";

import { PROJECT_ROW_DELETE, PROJECT_ROW_ICON, PROJECT_ROW_RENAME, projectRowMenu } from "../commands/project-row-menu.ts";
import { PROJECT_COMMANDS } from "../commands/session-window-commands.ts";
import { acceleratorKeys } from "../commands/keys.ts";
import { MoreIcon, PinIcon, PinOffIcon } from "../components/Icons.tsx";
import { useRouter } from "../pages/router.tsx";
import type { ProjectSummary } from "../protocol/projects.ts";
import { relativeTime, type SessionStatus } from "../protocol/sessions.ts";
import type { SavedSessionTags, SessionIcon as ChosenIcon } from "../protocol/session-tags.ts";
import { SessionIcon } from "../session/SessionIcon.tsx";
import { generatedSessionGlyph } from "../session/session-glyphs.ts";
import { SessionIconPicker } from "../session/SessionIconPicker.tsx";
import { setSessionTagIcon } from "../state/useSessionTags.ts";
import { ContextMenu } from "../workbench/ContextMenu.tsx";
import { useWorkbench } from "../workbench/context.tsx";
import { RenameProjectDialog } from "./RenameProjectDialog.tsx";
import { useHeldProjectRecord, type ProjectThreadReport } from "./record.ts";
import { projectCoordinator, projectStatus, type ProjectRowLookup } from "./threadRows.ts";

export interface ProjectListProps {
    readonly rows: ProjectRowLookup;
    readonly now: number;
    readonly pinned: readonly string[];
    readonly tags: SavedSessionTags;
    // Cmd+number for sidebar rows, keyed "project:<id>". The page passes none.
    readonly shortcutSlots?: ReadonlyMap<string, number>;
    readonly onOpenProject: (project: ProjectSummary) => void;
    readonly onTogglePin: (id: string) => void;
}

interface ProjectRowProps extends Omit<ProjectListProps, "tags"> {
    readonly project: ProjectSummary;
    readonly icon: ChosenIcon;
    // Thread reports, when this project's record is loaded.
    readonly reports?: ReadonlyMap<string, ProjectThreadReport>;
    readonly onOpenIconPicker: (id: string, anchor: HTMLElement) => void;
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

function sameIcon(prev: ChosenIcon, next: ChosenIcon): boolean {
    if (prev === next) return true;
    if (prev.kind === "emoji") return next.kind === "emoji" && prev.emoji === next.emoji;
    return next.kind === "glyph" && prev.glyph === next.glyph && prev.color === next.color;
}

export function sameProjectRow(prev: ProjectRowProps, next: ProjectRowProps): boolean {
    if (prev.project !== next.project) return false;
    if (!sameIcon(prev.icon, next.icon)) return false;
    const id = prev.project.id;
    if (prev.pinned.includes(id) !== next.pinned.includes(id)) return false;
    if (prev.shortcutSlots?.get(`project:${id}`) !== next.shortcutSlots?.get(`project:${id}`)) return false;
    if (prev.reports !== next.reports) return false;
    if (prev.onOpenIconPicker !== next.onOpenIconPicker
        || prev.onOpenProject !== next.onOpenProject
        || prev.onTogglePin !== next.onTogglePin) return false;
    const sameSessions = (prev.project.sessions ?? []).every((session) => prev.rows.get(session.id) === next.rows.get(session.id));
    return sameSessions && relativeTime(prev.project.updated_at, prev.now) === relativeTime(next.project.updated_at, next.now);
}

// Unpinning or deleting can remove a focused row; focus moves to a neighbour, or to the Projects nav row.
function useFocusHandoff(item: RefObject<HTMLLIElement | null>): void {
    useLayoutEffect(() => {
        const row = item.current;
        return () => {
            if (row === null || !row.contains(row.ownerDocument.activeElement)) return;
            const neighbour = row.nextElementSibling ?? row.previousElementSibling;
            const target = neighbour?.querySelector<HTMLElement>(".project-row")
                ?? row.ownerDocument.querySelector<HTMLElement>('.nav-row[data-page="projects"]');
            target?.focus();
        };
    }, [item]);
}

function ProjectRowView({ project, icon, onOpenIconPicker, ...props }: ProjectRowProps) {
    const { route } = useRouter();
    const { run } = useWorkbench();
    const rowRef = useRef<HTMLButtonElement>(null);
    const itemRef = useRef<HTMLLIElement>(null);
    useFocusHandoff(itemRef);
    const [menu, setMenu] = useState<{ readonly x: number; readonly y: number }>();
    const [renaming, setRenaming] = useState(false);
    const coordinator = projectCoordinator(project);
    const pinned = props.pinned.includes(project.id);
    const status = projectStatus(project, props.rows, props.reports);
    const active = route.kind === "session" && (project.sessions ?? []).some((session) => session.id === route.agentId);
    const shortcutSlot = props.shortcutSlots?.get(`project:${project.id}`);
    const label = [project.title, statusLabel(status)].filter((part) => part !== undefined).join(", ");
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
        <li ref={itemRef} className="session-item project-item" data-nested="false" data-depth="0" data-last="false">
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
                <StatusMark status={status} />
                {status === "idle" ? <span className="session-time">{relativeTime(project.updated_at, props.now)}</span> : null}
                {shortcutSlot === undefined ? null : (
                    <kbd className="session-shortcut" aria-hidden="true">
                        {acceleratorKeys(`CmdOrCtrl+${shortcutSlot}`, window.veraDesktop?.platform ?? "darwin").join("")}
                    </kbd>
                )}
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

interface ProjectRowsProps extends ProjectListProps {
    readonly projects: readonly ProjectSummary[];
}

export function ProjectRows({ projects, tags, ...props }: ProjectRowsProps) {
    const record = useHeldProjectRecord();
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
                            reports={record.projectId === project.id ? record.reports : undefined}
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

interface PinnedProjectsProps extends ProjectListProps {
    // Pinned rows in pin order, including rows read by id outside the loaded pages.
    readonly projects: readonly ProjectSummary[];
}

// The Pinned heading for a sidebar with pinned projects and no pinned session.
export function PinnedProjectsSection(props: PinnedProjectsProps) {
    if (props.projects.length === 0) return null;
    return (
        <section className="session-group" data-group="pinned" data-kind="pinned" data-open="true">
            <div className="group-head" data-kind="pinned">
                <span className="group-title" data-kind="pinned">Pinned</span>
            </div>
            <ProjectRows {...props} />
        </section>
    );
}
