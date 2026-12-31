import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore, type KeyboardEvent, type MouseEvent, type ReactNode } from "react";
import { createPortal } from "react-dom";

import { openChatSessions } from "../chat/open.ts";
import { chatTabs } from "../chat/store.ts";
import { useNewChatFolder } from "../composer/newChatFolder.ts";
import { acceleratorKeys, SESSION_SHORTCUTS } from "../commands/keys.ts";
import { registerSidebarSessionCycle, type SidebarSessionCycleTarget } from "./sidebar-session-cycle.ts";

import {
    SESSION_ROW_COLOR,
    SESSION_ROW_ICON,
    SESSION_ROW_SET_COLOR,
    sessionRowColorMenu,
    sessionRowMenu,
} from "../commands/session-row-menu.ts";
import {
    ChevronRightIcon,
    FolderIcon,
    MoreIcon,
    PinIcon,
    PinOffIcon,
} from "../components/Icons.tsx";
import { useRouter } from "../pages/router.tsx";
import { ProjectsGroup, PinnedProjects, PinnedProjectsSection, type ProjectsViewProps } from "../projects/ProjectsGroup.tsx";
import { NewProjectDialog } from "../projects/NewProjectDialog.tsx";
import { latestHomeRoute } from "../projects/create.ts";
import { openProject, openProjectRow as openProjectRowIn, openProjectThread } from "../projects/open.ts";
import { useProjectNames } from "../projects/names.ts";
import { ownershipStamp, useOwnedSessions } from "../projects/owned.ts";
import type { ProjectSummary } from "../protocol/projects.ts";
import { collapseProjects, ensurePinnedProjects, pinnedProjectList, reloadProjectsOnExpand, requestFocusProjectsReload, requestProjectsReload, useLoadedProjects } from "../projects/store.ts";
import { projectViewState } from "../projects/selection.ts";
import { newestProjectId, projectCoordinator, projectCoordinatorIds, projectRowFor, projectSessionIds, PROJECT_THREAD_PAGE, projectThreads } from "../projects/threadRows.ts";
import { ContextMenu } from "../workbench/ContextMenu.tsx";
import { useWorkbench } from "../workbench/context.tsx";
import { usePaneContextProvider } from "../workbench/pane-context.tsx";
import { PaneSnapshot } from "./pane-context-snapshot.ts";
import { SESSION_TAG_COLORS, type SessionIcon as SavedSessionIcon, type SessionTag, type SessionTagColor } from "../protocol/session-tags.ts";
import { canShowMoreSessions, relativeTime, type SessionRow } from "../protocol/sessions.ts";
import { SessionIcon } from "../session/SessionIcon.tsx";
import { SessionIconPicker } from "../session/SessionIconPicker.tsx";
import { ARCHIVED_KEY, CHATS_PER_STEP, buildSidebarTree, limitSidebarChats, withoutFamilies, type SidebarNode, type SidebarSection } from "../protocol/sidebarTree.ts";
import { takePinFocus, takeProjectPinFocus, toggleProjectPin, toggleSessionPin, usePinnedProjects, usePinnedSessions } from "../state/usePins.ts";
import { setSessionTagColor, setSessionTagIcon, useSessionTags } from "../state/useSessionTags.ts";
import { useSidebarGrouping } from "../state/useSidebarGrouping.ts";
import { useSurface } from "../state/useSurfaces.ts";
import { useViewEnvironment, type ViewProps } from "./env.tsx";

interface VisibleRow {
    readonly node: SidebarNode;
    readonly parentId?: string;
    readonly depth: number;
    // True at the top of a family, where Pin lives.
    readonly root: boolean;
    // A section heading puts its rows one column in, behind a folder guide line.
    readonly headed: boolean;
    // The ancestor columns that continue past this row.
    readonly guides: readonly boolean[];
    readonly last: boolean;
}

function visibleRows(section: SidebarSection, expanded: ReadonlySet<string>): readonly VisibleRow[] {
    // A shared folder row takes the heading's place and starts at the left edge like one.
    const headed = (section.kind === "folder" && !section.folderRow) || section.kind === "chats" || section.kind === "archived";
    const rows: VisibleRow[] = [];
    const walk = (
        node: SidebarNode,
        treeDepth: number,
        parentId: string | undefined,
        guides: readonly boolean[],
        last: boolean,
    ): void => {
        rows.push({
            node,
            parentId,
            depth: treeDepth + (headed ? 1 : 0),
            root: treeDepth === 0,
            headed,
            guides,
            last,
        });
        if (!expanded.has(node.row.id)) return;
        node.children.forEach((child, index) => {
            const lastChild = index === node.children.length - 1;
            // A top-of-family row has no branch column of its own to continue.
            const nextGuides = treeDepth === 0 ? [] : [...guides, !last];
            walk(child, treeDepth + 1, node.row.id, nextGuides, lastChild);
        });
    };
    section.nodes.forEach((node, index) => walk(node, 0, undefined, [], index === section.nodes.length - 1));
    return rows;
}

function rowLabel(row: SessionRow, color: SessionTagColor | undefined): string {
    const parts = [row.name];
    if (color !== undefined) parts.push(color);
    if (row.status === "working") parts.push("Working");
    if (row.status === "waiting") parts.push("Waiting on you");
    return parts.join(", ");
}

interface RowMenu {
    readonly x: number;
    readonly y: number;
    readonly page: "main" | "color";
}

interface RowProps {
    readonly row: SessionRow;
    readonly archiveRoot: SessionRow;
    readonly depth: number;
    readonly root: boolean;
    readonly headed: boolean;
    readonly guides: readonly boolean[];
    readonly last: boolean;
    readonly folderRow: boolean;
    readonly pinned: boolean;
    readonly tag: SessionTag | undefined;
    readonly recent: readonly SavedSessionIcon[];
    readonly reserveColor: boolean;
    readonly open: boolean;
    readonly childCount: number;
    readonly now: number;
    readonly shortcutSlot?: number;
    readonly onToggleFold: (id: string) => void;
    readonly onKeyDown: (event: KeyboardEvent<HTMLButtonElement>, id: string) => void;
}

function Row({
    row,
    archiveRoot,
    depth,
    root,
    headed,
    guides,
    last,
    folderRow,
    pinned,
    tag,
    recent,
    reserveColor,
    open,
    childCount,
    now,
    shortcutSlot,
    onToggleFold,
    onKeyDown,
}: RowProps) {
    const { route, navigate } = useRouter();
    const { run } = useWorkbench();
    const files = useSurface("files");
    const [menu, setMenu] = useState<RowMenu | undefined>();
    const [pickerOpen, setPickerOpen] = useState(false);
    const rowRef = useRef<HTMLButtonElement>(null);
    const desktop = window.veraDesktop !== undefined;
    const active = route.kind === "session" && route.agentId === row.id;
    const waitingHere = row.status === "waiting";
    const openMenu = (at: { readonly x: number; readonly y: number }): void => {
        setMenu({ ...at, page: "main" });
    };
    const runMenu = (command: string, args: unknown): void => {
        if (command === SESSION_ROW_COLOR && menu !== undefined) {
            setMenu({ ...menu, page: "color" });
        } else if (command === SESSION_ROW_ICON) {
            setPickerOpen(true);
        } else if (command === SESSION_ROW_SET_COLOR) {
            const color = SESSION_TAG_COLORS.find((candidate) => candidate === args);
            setSessionTagColor(row.id, color);
        } else {
            run(command, args);
        }
    };
    const more = (event: MouseEvent<HTMLButtonElement>): void => {
        const box = event.currentTarget.getBoundingClientRect();
        openMenu({ x: box.left, y: box.bottom });
    };
    const openRow = (): void => navigate({ kind: "session", agentId: row.id, title: row.name });
    const lineClick = (event: MouseEvent<HTMLDivElement>): void => {
        if (event.target instanceof Element && event.target.closest("button") === null) openRow();
    };
    const context = (event: MouseEvent<HTMLLIElement>): void => {
        event.preventDefault();
        openMenu({ x: event.clientX, y: event.clientY });
    };
    return (
        <li
            className="session-item"
            data-nested={!root}
            data-depth={depth}
            data-last={last}
            onContextMenu={context}
        >
            <div className="session-line" data-shortcut-slot={root && shortcutSlot !== undefined ? shortcutSlot : undefined} onClick={lineClick}>
                {headed ? <span className="session-branch" data-guide="true" aria-hidden="true" /> : null}
                {guides.map((continues, index) => (
                    <span key={index} className="session-branch" data-continue={continues} aria-hidden="true" />
                ))}
                {depth > 0 && (!headed || !root) ? (
                    <span className="session-branch" data-current="true" data-last={last} aria-hidden="true" />
                ) : null}
                <button
                    type="button"
                    ref={rowRef}
                    className="session-row"
                    data-session={row.id}
                    data-live={row.live}
                    data-status={row.status}
                    data-nested={!root}
                    data-active={active}
                    aria-current={active ? "page" : undefined}
                    aria-label={rowLabel(row, tag?.color)}
                    title={row.name}
                    onClick={openRow}
                    onKeyDown={(event) => onKeyDown(event, row.id)}
                >
                    {folderRow ? <FolderIcon className="session-folder-icon" /> : null}
                    {reserveColor ? (
                        <span className="session-tag-slot" aria-hidden="true">
                            {tag?.color === undefined ? null : (
                                <span className="session-tag-dot" data-color={tag.color} style={{ background: `var(--session-tag-${tag.color})` }} />
                            )}
                        </span>
                    ) : null}
                    {desktop ? <SessionIcon sessionId={row.id} subagent={row.parentId !== undefined} icon={tag?.icon} className="session-row-icon" /> : null}
                    <span className="session-name" data-folder={folderRow}>{row.name}</span>
                </button>
                {childCount === 0 ? null : (
                    <button
                        type="button"
                        className="session-fold"
                        aria-label={`${open ? "Collapse" : "Expand"} ${row.name} subagents, ${childCount}`}
                        aria-expanded={open}
                        title={open ? "Hide subagents" : "Show subagents"}
                        onClick={() => onToggleFold(row.id)}
                    >
                        <span className="session-count">{childCount}</span>
                        <ChevronRightIcon className="session-fold-icon" />
                    </button>
                )}
                <span className="session-line-spacer" />
                {row.status === "working" ? (
                    <span className="session-spinner" role="img" aria-label="Working" />
                ) : waitingHere ? (
                    <span className="session-dot" data-running="true" role="img" aria-label="Waiting on you" />
                ) : root ? (
                    <span className="session-time">{relativeTime(row.updatedAt, now)}</span>
                ) : null}
                {!root || shortcutSlot === undefined ? null : (
                    <kbd className="session-shortcut" aria-hidden="true">
                        {acceleratorKeys(`CmdOrCtrl+${shortcutSlot}`, window.veraDesktop?.platform ?? "darwin").join("")}
                    </kbd>
                )}
                <span className="session-more-slot">
                    <button
                        type="button"
                        className="session-more"
                        aria-label={`${row.name} menu`}
                        aria-haspopup="menu"
                        title="Session menu"
                        onClick={more}
                    >
                        <MoreIcon />
                    </button>
                </span>
                {!root ? null : (
                    <button
                        type="button"
                        className="session-pin"
                        data-pin={row.id}
                        data-pinned={pinned}
                        aria-label={pinned ? `Unpin ${row.name}` : `Pin ${row.name}`}
                        aria-pressed={pinned}
                        title={pinned ? "Unpin session" : "Pin session"}
                        onClick={() => toggleSessionPin(row.id)}
                    >
                        {pinned ? <PinOffIcon /> : <PinIcon />}
                    </button>
                )}
            </div>
            {menu === undefined ? null : (
                <ContextMenu
                    key={menu.page}
                    x={menu.x}
                    y={menu.y}
                    entries={menu.page === "color" ? sessionRowColorMenu(tag?.color) : sessionRowMenu(row, pinned, files, archiveRoot, root, desktop)}
                    onRun={runMenu}
                    onClose={() => setMenu(undefined)}
                />
            )}
            {!pickerOpen || rowRef.current === null ? null : (
                <SessionIconPicker
                    anchor={rowRef.current}
                    recent={recent}
                    onPick={(icon) => {
                        setSessionTagIcon(row.id, icon);
                        setPickerOpen(false);
                    }}
                    onClose={() => setPickerOpen(false)}
                />
            )}
        </li>
    );
}

interface SectionProps {
    readonly section: SidebarSection;
    readonly open: boolean;
    readonly rows: readonly VisibleRow[];
    readonly expanded: ReadonlySet<string>;
    readonly pins: readonly string[];
    readonly tags: Readonly<Record<string, SessionTag>>;
    readonly recent: readonly SavedSessionIcon[];
    readonly reserveColor: boolean;
    readonly now: number;
    readonly shortcutSlots: ReadonlyMap<string, number>;
    readonly onToggleSection: (key: string) => void;
    readonly onToggleFold: (id: string) => void;
    readonly onKeyDown: (event: KeyboardEvent<HTMLButtonElement>, id: string) => void;
    readonly leading?: ReactNode;
}

function Section({ section, open, rows, expanded, pins, tags, recent, reserveColor, now, shortcutSlots, onToggleSection, onToggleFold, onKeyDown, leading }: SectionProps) {
    const { route, navigate } = useRouter();
    const active = route.kind === "workspace" && section.kind === "folder" && route.folder === section.workspace;
    const heading = section.title !== "" && !section.folderRow;
    return (
        <section className="session-group" data-group={section.key} data-kind={section.kind} data-workspace={section.workspace} data-open={open} data-heading={heading ? "true" : "false"}>
            {!heading ? null : section.kind === "pinned" ? (
                <div className="group-head" data-kind="pinned">
                    <span className="group-title" data-kind="pinned">{section.title}</span>
                </div>
            ) : section.kind === "folder" ? (
                <div className="group-head" data-kind="folder">
                    <FolderIcon className="group-folder-icon" />
                    <button
                        type="button"
                        className="group-title"
                        data-kind="folder"
                        title={`Open ${section.workspace}`}
                        data-active={active}
                        aria-current={active ? "page" : undefined}
                        onClick={() => navigate({ kind: "workspace", folder: section.workspace })}
                    >
                        {section.title}
                    </button>
                </div>
            ) : (
                <div className="group-head" data-kind={section.kind}>
                    <button
                        type="button"
                        className="group-disclose"
                        aria-label={open ? `Collapse ${section.title}` : `Expand ${section.title}`}
                        aria-expanded={open}
                        onClick={() => onToggleSection(section.key)}
                    >
                        <ChevronRightIcon className="group-chevron" />
                    </button>
                    <button
                        type="button"
                        className="group-title"
                        onClick={() => onToggleSection(section.key)}
                    >
                        {section.title}
                    </button>
                </div>
            )}
            {open ? (
                <>
                    {leading}
                    <ul className="session-list">
                    {rows.map(({ node, depth, root, headed, guides, last }) => (
                        <Row
                            key={node.row.id}
                            row={node.row}
                            archiveRoot={node.archiveRoot}
                            depth={depth}
                            root={root}
                            headed={headed}
                            guides={guides}
                            last={last}
                            folderRow={section.folderRow && root}
                            pinned={pins.includes(node.row.id)}
                            tag={Object.hasOwn(tags, node.row.id) ? tags[node.row.id] : undefined}
                            recent={recent}
                            reserveColor={reserveColor}
                            open={expanded.has(node.row.id)}
                            childCount={node.children.length}
                            now={now}
                            shortcutSlot={shortcutSlots.get(`session:${node.row.id}`)}
                            onToggleFold={onToggleFold}
                            onKeyDown={onKeyDown}
                        />
                    ))}
                    </ul>
                </>
            ) : null}
        </section>
    );
}

export function SessionsView({ visible }: ViewProps) {
    const { connection: state, showMoreSessions, getWorkRows } = useViewEnvironment();
    const [windowShown, setWindowShown] = useState(true);
    const [documentShown, setDocumentShown] = useState(() => document.visibilityState === "visible");
    useEffect(() => {
        const update = (): void => setDocumentShown(document.visibilityState === "visible");
        document.addEventListener("visibilitychange", update);
        const off = window.veraDesktop?.onEvent((event) => {
            if (event.type === "window_shown") setWindowShown(event.shown);
        });
        return () => { document.removeEventListener("visibilitychange", update); off?.(); };
    }, []);
    const pins = usePinnedSessions();
    const projectPins = usePinnedProjects();
    const hasProjectsBridge = window.veraDesktop?.projects !== undefined;
    const projects = useLoadedProjects();
    const router = useRouter();
    const newChat = useNewChatFolder();
    const draftRoute = newChat?.route ?? latestHomeRoute(router.workbench.router);
    const tags = useSessionTags();
    const grouping = useSidebarGrouping();
    const [expanded, setExpanded] = useState<ReadonlySet<string>>(() => new Set());
    const [projectThreadLimits, setProjectThreadLimits] = useState<ReadonlyMap<string, number>>(() => new Map());
    const [createOpen, setCreateOpen] = useState(false);
    const [chatLimit, setChatLimit] = useState(CHATS_PER_STEP);
    // Set while a Show more click waits on the host: how many chats were listed at the click.
    const listedAtClick = useRef<number | undefined>(undefined);
    const listRef = useRef<HTMLDivElement>(null);
    const hadArchived = useRef(false);
    const workbench = useWorkbench();
    const { dispatch } = workbench;
    const folds = workbench.layout.sidebarFolds;
    const projectsCollapsed = folds.projectsCollapsed;
    const expandedProjects = useMemo(() => new Set(folds.expandedProjects), [folds.expandedProjects]);
    const closedSections = useMemo(() => new Set(folds.closedSections), [folds.closedSections]);
    const seenSessions = useRef<{ readonly ids: ReadonlySet<string>; readonly newest: number } | undefined>(undefined);
    const rows = state.sessionRows;
    const rawProjectRows = useMemo(() => new Map((rows ?? []).map((row) => [row.id, row] as const)), [rows]);
    const pinnedProjectRows = useMemo(
        () => pinnedProjectList(projects.projects, projects.pinnedProjects, projectPins),
        [projects.projects, projects.pinnedProjects, projectPins],
    );
    const allProjects = useMemo(() => {
        const byId = new Map<string, (typeof projects.projects)[number]>();
        for (const project of [...projects.projects, ...pinnedProjectRows]) byId.set(project.id, project);
        return [...byId.values()];
    }, [projects.projects, pinnedProjectRows]);
    const loadedOwned = useMemo(() => projectSessionIds(allProjects), [allProjects]);
    // Kept after a collapse drops later project pages, so their threads are still known.
    const seenThreads = useRef(new Set<string>());
    for (const project of allProjects) {
        for (const thread of projectThreads(project)) seenThreads.current.add(thread.id);
    }
    const pinnedOwned = useMemo(() => projectSessionIds(pinnedProjectRows), [pinnedProjectRows]);
    const rowIds = useMemo(() => (rows ?? []).map((row) => row.id), [rows]);
    const loadedCoordinators = useMemo(() => projectCoordinatorIds(projects), [projects]);
    // Sessions of projects past the loaded pages, which Show more in Projects reaches.
    const stamp = useMemo(() => ownershipStamp(projects.projects), [projects.projects]);
    const { owned: hostOwned, coordinators } = useOwnedSessions({
        active: hasProjectsBridge && projects.status === "ready",
        rowIds,
        known: loadedOwned,
        knownCoordinators: loadedCoordinators,
        stamp,
    });
    // A session leaves the flat list, with its subagents, only while its project row is drawn:
    // under Projects when it is open, or under Pinned. A session pinned on its own stays under
    // Pinned, with its subagents, and also shows under its project. A coordinator leaves the flat
    // list whether or not its row is drawn.
    const listRows = useMemo(() => {
        if (rows === undefined) return undefined;
        const listed = projectsCollapsed ? [...pinnedOwned] : [...loadedOwned, ...hostOwned];
        const hidden = new Set([...listed, ...loadedCoordinators, ...coordinators]);
        if (hidden.size === 0) return rows;
        const kept = pins.length === 0 ? hidden : new Set([...hidden].filter((id) => !pins.includes(id)));
        return withoutFamilies(rows, kept);
    }, [rows, projectsCollapsed, pinnedOwned, loadedOwned, hostOwned, loadedCoordinators, coordinators, pins]);
    // Closing Projects hides its rows; a pinned project that stays under Pinned keeps its names.
    const visibleExpandedProjects = useMemo(() => {
        if (!projectsCollapsed) return expandedProjects;
        const pinnedIds = new Set(pinnedProjectRows.map((project) => project.id));
        return new Set([...expandedProjects].filter((id) => pinnedIds.has(id)));
    }, [expandedProjects, pinnedProjectRows, projectsCollapsed]);
    const projectNames = useProjectNames({
        projects: allProjects,
        expanded: visibleExpandedProjects,
        threadLimits: projectThreadLimits,
        loaded: rawProjectRows,
        attached: state.phase === "attached",
        request: getWorkRows,
    });
    const projectRows = useMemo(() => ({
        get: (id: string) => projectRowFor(id, rawProjectRows, projectNames),
    }), [rawProjectRows, projectNames]);
    const openContext = useRef({ rows: projectRows });
    openContext.current = { rows: projectRows };
    const openProjectRow = useCallback((project: Parameters<typeof openProject>[1]) => {
        openProjectRowIn({ layout: workbench.layout, dispatch: workbench.dispatch, navigate: router.navigate }, project, openContext.current.rows);
    }, [workbench, router]);
    const openThreadRow = useCallback((project: Parameters<typeof openProjectThread>[1], thread: Parameters<typeof openProjectThread>[2]) => {
        openProjectThread(workbench, project, thread, openContext.current.rows);
    }, [workbench]);
    const openCreatedProject = useCallback((project: ProjectSummary, agentId: string) => {
        openProject(workbench, project, openContext.current.rows);
        router.navigate({ kind: "session", agentId, title: project.title });
    }, [workbench, router]);
    const toggleProject = useCallback((id: string) => {
        dispatch({ type: "toggleProjectFold", project: id });
    }, [dispatch]);
    const showThreads = useCallback((id: string) => {
        setProjectThreadLimits((current) => {
            const next = new Map(current);
            next.set(id, (current.get(id) ?? PROJECT_THREAD_PAGE) + PROJECT_THREAD_PAGE);
            return next;
        });
    }, []);
    const toggleProjects = useCallback(() => {
        const next = !projectsCollapsed;
        dispatch({ type: "setProjectsCollapsed", collapsed: next });
        if (next) collapseProjects();
        else reloadProjectsOnExpand();
    }, [projectsCollapsed, dispatch]);
    useEffect(() => {
        if (rows === undefined) return;
        const ids = new Set(rows.map((row) => row.id));
        const newest = rows.reduce((max, row) => Math.max(max, row.updatedAt ?? 0), 0);
        const seen = seenSessions.current;
        if (seen !== undefined) {
            for (const row of rows) {
                if (!seen.ids.has(row.id) && (row.updatedAt ?? 0) > seen.newest) {
                    requestProjectsReload();
                    break;
                }
            }
        }
        seenSessions.current = { ids, newest: Math.max(seen?.newest ?? 0, newest) };
        setExpanded((current) => {
            const kept = [...current].filter((id) => ids.has(id));
            return kept.length === current.size ? current : new Set(kept);
        });
        // A section that leaves the list starts collapsed when it returns. A window that never
        // had it keeps the saved fold, since older archived sessions may not be loaded.
        const hasArchived = rows.some((row) => row.archived === true);
        if (hadArchived.current && !hasArchived) {
            dispatch({ type: "setSectionClosed", section: ARCHIVED_KEY, closed: true });
        }
        hadArchived.current = hasArchived;
    }, [rows, dispatch]);
    useEffect(() => {
        if (projects.status !== "ready" || folds.expandedProjects !== undefined) return;
        const first = newestProjectId(projects.projects);
        dispatch({ type: "seedExpandedProjects", projects: first === undefined ? [] : [first] });
    }, [projects.status, projects.projects, folds.expandedProjects, dispatch]);
    useEffect(() => {
        if (projects.status !== "ready") return;
        ensurePinnedProjects(projectPins);
    }, [projects.status, projects.projects, projects.pinnedProjects, projectPins]);
    useEffect(() => {
        const onFocus = (): void => requestFocusProjectsReload();
        window.addEventListener("focus", onFocus);
        return () => window.removeEventListener("focus", onFocus);
    }, []);
    useEffect(() => {
        const id = takeProjectPinFocus();
        if (id === undefined) return;
        const target = listRef.current === null
            ? undefined
            : [...listRef.current.querySelectorAll<HTMLElement>("[data-project-pin]")].find((element) => element.dataset.projectPin === id);
        target?.focus();
    }, [projectPins]);
    useEffect(() => {
        const id = takePinFocus();
        if (id === undefined) return;
        const target = listRef.current === null
            ? undefined
            : [...listRef.current.querySelectorAll<HTMLElement>("[data-pin]")].find((element) => element.dataset.pin === id);
        target?.focus();
    }, [pins]);
    const chatEntries = useSyncExternalStore(chatTabs.subscribe, chatTabs.snapshot);
    const openIds = openChatSessions(workbench.layout, chatEntries);
    const sidebarList = (loaded: readonly SessionRow[]) => {
        const limited = limitSidebarChats(buildSidebarTree(listRows ?? loaded, pins, grouping), chatLimit, openIds, closedSections);
        const canPage = canShowMoreSessions(state.sessions, loaded.length, state.sessionNextCursor);
        return { ...limited, canPage, canShowMore: limited.leftOut > 0 || canPage };
    };
    // A request that brings no page ends the click that made it.
    const askForPage = (): void => showMoreSessions(() => { listedAtClick.current = undefined; });
    // A page can hold nothing the list draws, so ask again until a click has added a chat.
    useEffect(() => {
        if (listedAtClick.current === undefined || rows === undefined) return;
        const { listed, canPage } = sidebarList(rows);
        if (canPage && listed <= listedAtClick.current) askForPage();
        else listedAtClick.current = undefined;
    }, [state.sessionNextCursor]);
    usePaneContextProvider(state.phase === "attached" && rows !== undefined && rows.length > 0 ? () => {
        const snapshot = new PaneSnapshot("Sessions");
        const { tree, canShowMore } = sidebarList(rows);
        for (const section of tree.sections) {
            if (section.title !== "" && !section.folderRow) snapshot.add(`${section.title}\n`);
            const open = section.kind === "pinned" || section.kind === "flat" || section.kind === "folder"
                || section.folderRow || !closedSections.has(section.key);
            if (!open) continue;
            for (const entry of visibleRows(section, expanded)) {
                snapshot.add(`${"  ".repeat(entry.depth)}${rowLabel(entry.node.row, undefined)}\n`);
            }
        }
        if (state.sessionRowsStale) snapshot.add("Session list is stale.\n");
        if (canShowMore) snapshot.add("More chats are not listed.\n");
        return snapshot.item();
    } : undefined);
    const routerRef = useRef(router);
    routerRef.current = router;
    useEffect(() => {
        const isMac = (window.veraDesktop?.platform ?? "darwin") === "darwin";
        const isPrimaryModifier = (event: globalThis.KeyboardEvent): boolean => (
            isMac
                ? event.key === "Meta" || event.code === "MetaLeft" || event.code === "MetaRight"
                : event.key === "Control" || event.code === "ControlLeft" || event.code === "ControlRight"
        );
        const hasPrimaryModifier = (event: { readonly metaKey: boolean; readonly ctrlKey: boolean }): boolean => (
            isMac ? event.metaKey : event.ctrlKey
        );
        let timer: ReturnType<typeof setTimeout> | undefined;
        const hide = (): void => {
            if (timer !== undefined) {
                clearTimeout(timer);
                timer = undefined;
            }
            delete document.documentElement.dataset.modHeld;
        };
        const hasOnlyPrimaryModifier = (event: globalThis.KeyboardEvent): boolean => (
            (isMac ? event.metaKey && !event.ctrlKey : event.ctrlKey && !event.metaKey)
            && !event.altKey
            && !event.shiftKey
        );
        const showAfterHold = (): void => {
            if (timer !== undefined || document.documentElement.dataset.modHeld === "true") return;
            timer = setTimeout(() => {
                timer = undefined;
                document.documentElement.dataset.modHeld = "true";
            }, 75);
        };
        const offDesktop = window.veraDesktop?.onEvent((event) => {
            if (event.type !== "primary_modifier") return;
            if (event.down) showAfterHold();
            else hide();
        });
        const onKeyDown = (event: globalThis.KeyboardEvent): void => {
            if (isPrimaryModifier(event)) {
                if (!event.repeat) showAfterHold();
                return;
            }
            if (!hasPrimaryModifier(event)) {
                hide();
                return;
            }
            // Handle Cmd/Ctrl+1..9 in the renderer so Electron's before-input-event never swallows keyUp Meta.
            if (!event.repeat && hasOnlyPrimaryModifier(event) && /^Digit[1-9]$/.test(event.code)) {
                const slot = Number(event.code.slice(5));
                const target = shortcutTargetsRef.current[slot - 1];
                if (target !== undefined) {
                    event.preventDefault();
                    target.open();
                }
            }
        };
        const onKeyUp = (event: globalThis.KeyboardEvent): void => {
            if (isPrimaryModifier(event) || !hasPrimaryModifier(event)) hide();
        };
        const syncModifier = (event: globalThis.MouseEvent | PointerEvent | WheelEvent): void => {
            if ((timer !== undefined || document.documentElement.dataset.modHeld === "true") && !hasPrimaryModifier(event)) hide();
        };
        const onVisibilityChange = (): void => {
            if (document.visibilityState !== "visible") hide();
        };
        window.addEventListener("keydown", onKeyDown, true);
        window.addEventListener("keyup", onKeyUp, true);
        window.addEventListener("mousedown", syncModifier, true);
        window.addEventListener("blur", hide);
        document.addEventListener("visibilitychange", onVisibilityChange);
        return () => {
            offDesktop?.();
            window.removeEventListener("keydown", onKeyDown, true);
            window.removeEventListener("keyup", onKeyUp, true);
            window.removeEventListener("mousedown", syncModifier, true);
            window.removeEventListener("blur", hide);
            document.removeEventListener("visibilitychange", onVisibilityChange);
            hide();
        };
    }, []);
    const visibleRootTargetsRef = useRef<readonly SidebarSessionCycleTarget[]>([]);
    const shortcutTargetsRef = useRef<readonly SidebarSessionCycleTarget[]>([]);
    useEffect(() => registerSidebarSessionCycle({
        getTargets: () => visibleRootTargetsRef.current,
    }), []);
    useEffect(() => {
        const disposers: (() => void)[] = [];
        SESSION_SHORTCUTS.forEach((shortcut, index) => {
            if (router.commands.has(shortcut.command)) return;
            disposers.push(router.commands.register({
                id: shortcut.command,
                title: shortcut.label,
                run: () => {
                    const target = shortcutTargetsRef.current[index];
                    if (target !== undefined) target.open();
                },
            }));
        });
        return () => {
            for (const dispose of disposers) dispose();
        };
    }, [router]);
    if (state.phase !== "attached" || rows === undefined) {
        visibleRootTargetsRef.current = [];
        shortcutTargetsRef.current = [];
        return <p className="view-empty">{state.phase === "attached" ? "Loading sessions." : "Not connected to the host."}</p>;
    }
    if (!hasProjectsBridge && rows.length === 0 && projects.projects.length === 0) {
        visibleRootTargetsRef.current = [];
        shortcutTargetsRef.current = [];
        return <p className="view-empty">No sessions in this home yet.</p>;
    }
    const emptyHome = rows.length === 0 && projects.projects.length === 0;
    const now = Date.now();
    const projectView: ProjectsViewProps = {
        projects: projects.projects,
        rows: rawProjectRows,
        details: projectNames,
        now,
        pinned: projectPins,
        pinnedProjects: pinnedProjectRows,
        tags,
        expanded: expandedProjects,
        threadLimits: projectThreadLimits,
        onToggleProject: toggleProject,
        onShowThreads: showThreads,
        onOpenProject: openProjectRow,
        onOpenThread: openThreadRow,
        onTogglePin: toggleProjectPin,
    };
    const { tree, listed, leftOut, nextLimit, canPage, canShowMore } = sidebarList(rows);
    // Loaded rows are used first; a page is asked for when they cannot fill the step.
    const showMore = (): void => {
        setChatLimit(nextLimit);
        if (!canPage || leftOut >= CHATS_PER_STEP) return;
        listedAtClick.current = listed;
        askForPage();
    };
    const sectionOpen = (section: SidebarSection): boolean => section.kind === "pinned"
        || section.kind === "flat"
        || section.kind === "folder"
        || section.folderRow
        || !closedSections.has(section.key);
    const shownAll = tree.sections.map((section) => ({
        section,
        open: sectionOpen(section),
        rows: sectionOpen(section) ? visibleRows(section, expanded) : [],
    }));
    const pinnedEntry = shownAll.find((entry) => entry.section.kind === "pinned");
    const shown = shownAll.filter((entry) => entry.section.kind !== "pinned");
    const visibleFlat = [...(pinnedEntry === undefined ? [] : [pinnedEntry]), ...shown].flatMap((entry) => entry.rows);
    const reserveColor = window.veraDesktop !== undefined && visibleFlat.some((entry) => tags.sessions[entry.node.row.id]?.color !== undefined);
    const toggleFold = (id: string): void => setExpanded((current) => {
        const next = new Set(current);
        if (!next.delete(id)) next.add(id);
        return next;
    });
    const toggleSection = (key: string): void => dispatch({ type: "toggleSectionFold", section: key });
    const focusRow = (id: string): void => {
        const target = listRef.current === null
            ? undefined
            : [...listRef.current.querySelectorAll<HTMLElement>("[data-session]")].find((element) => element.dataset.session === id);
        target?.focus();
    };
    const onKeyDown = (event: KeyboardEvent<HTMLButtonElement>, id: string): void => {
        const index = visibleFlat.findIndex((entry) => entry.node.row.id === id);
        const here = visibleFlat[index];
        if (here === undefined) return;
        if (event.key === "ArrowDown" || event.key === "ArrowUp") {
            const next = visibleFlat[index + (event.key === "ArrowDown" ? 1 : -1)];
            if (next === undefined) return;
            event.preventDefault();
            focusRow(next.node.row.id);
            return;
        }
        if (event.key === "ArrowRight") {
            if (here.node.children.length === 0) return;
            event.preventDefault();
            if (!expanded.has(id)) toggleFold(id);
            else focusRow(here.node.children[0]!.row.id);
            return;
        }
        if (event.key === "ArrowLeft") {
            if (here.node.children.length > 0 && expanded.has(id)) {
                event.preventDefault();
                toggleFold(id);
                return;
            }
            if (here.parentId === undefined) return;
            event.preventDefault();
            focusRow(here.parentId);
        }
    };
    const toProjectTarget = (project: ProjectSummary): SidebarSessionCycleTarget => {
        const coordinator = projectCoordinator(project);
        const threads = projectThreads(project);
        return {
            key: `project:${project.id}`,
            open: () => openProjectRow(project),
            isCurrent: () => {
                const current = routerRef.current.route;
                if (current.kind === "session") {
                    return coordinator?.id === current.agentId || threads.some((thread) => thread.id === current.agentId);
                }
                return current.kind === "home" && projectViewState()?.project.id === project.id;
            },
        };
    };
    const toSessionTarget = (item: VisibleRow): SidebarSessionCycleTarget => ({
        key: `session:${item.node.row.id}`,
        open: () => routerRef.current.navigate({ kind: "session", agentId: item.node.row.id, title: item.node.row.name }),
        isCurrent: () => {
            const current = routerRef.current.route;
            return current.kind === "session" && current.agentId === item.node.row.id;
        },
    });
    const unpinnedProjects = hasProjectsBridge && !projectsCollapsed
        ? projects.projects.filter((project) => !projectPins.includes(project.id))
        : [];
    const pinnedRootSessions = pinnedEntry === undefined ? [] : pinnedEntry.rows.filter((item) => item.root);
    // Collapsing Projects releases threads into the list below; they get no number and are not stepped to.
    const otherRootSessions = shown.flatMap((entry) => entry.rows)
        .filter((item) => item.root && !seenThreads.current.has(item.node.row.id));
    // Match visual sidebar order top-to-bottom: pinned projects, pinned sessions, projects, then remaining root sessions.
    const visibleRootTargets: SidebarSessionCycleTarget[] = [
        ...pinnedProjectRows.map(toProjectTarget),
        ...pinnedRootSessions.map(toSessionTarget),
        ...unpinnedProjects.map(toProjectTarget),
        ...otherRootSessions.map(toSessionTarget),
    ];
    visibleRootTargetsRef.current = visibleRootTargets;
    const shortcutTargets = visibleRootTargets.slice(0, SESSION_SHORTCUTS.length);
    shortcutTargetsRef.current = shortcutTargets;
    const shortcutSlots = new Map<string, number>();
    shortcutTargets.forEach((item, index) => {
        shortcutSlots.set(item.key, index + 1);
    });
    const projectViewWithShortcuts: ProjectsViewProps = { ...projectView, shortcutSlots };
    return (
        <div className="sessions-view" ref={listRef} data-stale={state.sessionRowsStale || undefined} data-motion-visible={visible && windowShown && documentShown} data-grouping={grouping}>
            {pinnedEntry === undefined ? (pinnedProjectRows.length === 0 ? null : <PinnedProjectsSection {...projectViewWithShortcuts} />) : (
                <Section
                    key={pinnedEntry.section.key}
                    section={pinnedEntry.section}
                    open={pinnedEntry.open}
                    rows={pinnedEntry.rows}
                    expanded={expanded}
                    pins={pins}
                    tags={tags.sessions}
                    recent={tags.recent}
                    reserveColor={reserveColor}
                    now={now}
                    shortcutSlots={shortcutSlots}
                    onToggleSection={toggleSection}
                    onToggleFold={toggleFold}
                    onKeyDown={onKeyDown}
                    leading={pinnedProjectRows.length === 0 ? undefined : <PinnedProjects {...projectViewWithShortcuts} />}
                />
            )}
            {hasProjectsBridge ? (
                <ProjectsGroup
                    {...projectViewWithShortcuts}
                    state={projects}
                    collapsed={projectsCollapsed}
                    onToggleCollapsed={toggleProjects}
                    onNewProject={() => setCreateOpen(true)}
                />
            ) : null}
            {emptyHome ? <p className="view-empty">No sessions in this home yet.</p> : null}
            {shown.map(({ section, open, rows: sectionRows }) => (
                <Section
                    key={section.key}
                    section={section}
                    open={open}
                    rows={sectionRows}
                    expanded={expanded}
                    pins={pins}
                    tags={tags.sessions}
                    recent={tags.recent}
                    reserveColor={reserveColor}
                    now={now}
                    shortcutSlots={shortcutSlots}
                    onToggleSection={toggleSection}
                    onToggleFold={toggleFold}
                    onKeyDown={onKeyDown}
                />
            ))}
            {canShowMore ? (
                <button type="button" className="sessions-show-more" onClick={showMore}>Show more</button>
            ) : null}
            {createOpen ? createPortal(
                <NewProjectDialog
                    bridge={window.veraDesktop}
                    onCreated={openCreatedProject}
                    onClose={() => setCreateOpen(false)}
                />,
                document.body,
            ) : null}
        </div>
    );
}
