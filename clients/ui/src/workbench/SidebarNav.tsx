import { useEffect, useState, type MouseEvent, type ReactNode } from "react";

import type { SavedFilter } from "../../../../packages/arc/src/types.ts";

import { NAVIGATION_COMMANDS, TOGGLE_PAGE_PIN_COMMAND } from "../commands/navigation-commands.ts";
import { acceleratorKeys } from "../commands/keys.ts";
import { ArcIcon, BellIcon, BlocksIcon, ChevronRightIcon, ComposeIcon, FolderIcon, NotesPageIcon, PageIcon, ShelfIcon, SearchIcon, type IconProps } from "../components/Icons.tsx";
import { canPinPage, libraryPages, sidebarPages } from "../pagepane/library.ts";
import { pageKey } from "../pagepane/library-cards.ts";
import type { ServedPage } from "../protocol/bridge.ts";
import { openPageWithRoom } from "../pagepane/open.ts";
import { NOTES_PAGE_PATH } from "../../../../extensions/notes/desktop-placement.ts";
import { DISCOVER_PAGE_PATH } from "../../../../extensions/discover/placement.ts";
import { knownProjects, useLoadedProjects } from "../projects/store.ts";
import { useHeldProjectRecord } from "../projects/record.ts";
import { anyProjectWaiting } from "../projects/threadRows.ts";
import { useDesktopFlags } from "../state/useDesktopFlags.ts";
import { usePinnedPages } from "../state/usePins.ts";
import { usePageLinks } from "../pagepane/PageLinks.tsx";
import { useRouter } from "../pages/router.tsx";
import { isArcListRoute, type PageKind } from "../pages/routes.ts";
import type { ArcSavedFilterSource } from "../pages/arc/saved-filters.ts";
import { waitingCount } from "../protocol/sessionGroups.ts";
import type { FlagKey } from "../state/desktopFlags.ts";
import { useVisibility } from "../state/useSurfaces.ts";
import { useViewEnvironment } from "../views/env.tsx";
import { useWorkbench } from "./context.tsx";
import { SavedFilterNav, type SavedFilterFocus } from "./SavedFilterNav.tsx";

interface PendingFilterFocus extends SavedFilterFocus {
    readonly source: ArcSavedFilterSource;
}

interface NavEntry {
    readonly page: PageKind;
    readonly title: string;
    readonly command: string;
    readonly Icon: (props: IconProps) => ReactNode;
    // Absent on New Chat and Projects, which no window flag hides.
    readonly flag?: FlagKey;
}

const ENTRIES: readonly NavEntry[] = [
    { page: "home", title: "New Chat", command: NAVIGATION_COMMANDS.newChat, Icon: ComposeIcon },
    { page: "search", title: "Search", command: NAVIGATION_COMMANDS.search, Icon: SearchIcon, flag: "search" },
    { page: "projects", title: "Projects", command: NAVIGATION_COMMANDS.projects, Icon: FolderIcon },
    { page: "work", title: "Work", command: NAVIGATION_COMMANDS.work, Icon: BellIcon, flag: "work" },
    { page: "customize", title: "Plugins", command: NAVIGATION_COMMANDS.customize, Icon: BlocksIcon, flag: "customize" },
];

// The pages of the main area; they stay above the sidebar's view containers wherever those move.
export function SidebarNav({ savedFilterSource }: { readonly savedFilterSource?: ArcSavedFilterSource } = {}) {
    const workbench = useWorkbench();
    const { run, layout, dispatch } = workbench;
    const { route, navigate, visitArc } = useRouter();
    const { pageServer, open } = usePageLinks();
    const { connection } = useViewEnvironment();
    const visible = useVisibility();
    const flags = useDesktopFlags();
    const pinnedPages = usePinnedPages((pageServer?.pages ?? []).some(canPinPage));
    const waiting = waitingCount(connection.sessionRows ?? []);
    useLoadedProjects();
    const projectRecord = useHeldProjectRecord();
    const hasProjects = window.veraDesktop?.projects !== undefined;
    const projectWaiting = hasProjects && anyProjectWaiting(knownProjects(), connection.sessionRows ?? [], projectRecord);
    const entries = ENTRIES.filter((entry) => {
        if (entry.page === "projects") return hasProjects;
        return entry.flag === undefined || visible[entry.flag];
    });
    // A saved search row is its own active row, so the Arc row steps aside while that row shows.
    const hasLibrary = libraryPages(pageServer?.pages ?? []).length > 0;
    const arcActive = (isArcListRoute(route) || route.kind === "arcTask")
        && !(route.kind === "arcTasks" && route.savedFilterId !== undefined && !layout.arcGroupCollapsed);
    const [pendingFilterFocus, setPendingFilterFocus] = useState<PendingFilterFocus | null>(null);

    useEffect(() => {
        if (!visible.arc || !layout.arcGroupCollapsed || savedFilterSource === undefined) return;
        const onCreated = (event: Event) => {
            const detail = (event as CustomEvent<{ source: ArcSavedFilterSource; savedFilter: SavedFilter }>).detail;
            const active = document.activeElement;
            if (detail.source !== savedFilterSource || !active?.closest("[data-arc-save-filter]")) return;
            setPendingFilterFocus({ source: detail.source, filter: detail.savedFilter, previous: active });
            dispatch({ type: "setArcGroupCollapsed", collapsed: false });
        };
        document.addEventListener("arc-saved-filter-created", onCreated);
        return () => document.removeEventListener("arc-saved-filter-created", onCreated);
    }, [visible.arc, layout.arcGroupCollapsed, savedFilterSource, dispatch]);

    useEffect(() => {
        if (!layout.arcGroupCollapsed && pendingFilterFocus !== null) setPendingFilterFocus(null);
    }, [layout.arcGroupCollapsed, pendingFilterFocus]);

    // Notes opens in the main area with the right pane closed.
    function openPage(page: ServedPage): void {
        if (page.path === NOTES_PAGE_PATH) {
            openPageWithRoom(workbench, page);
        } else {
            open({ page, path: page.path });
        }
    }

    // Only a pinned page's row has a menu; Vera's own rows stay.
    function openPageMenu(event: MouseEvent, page: ServedPage): void {
        if (!canPinPage(page)) return;
        event.preventDefault();
        workbench.openMenu(
            [{ kind: "item", label: "Unpin from Sidebar", command: TOGGLE_PAGE_PIN_COMMAND, args: pageKey(page) }],
            { x: event.clientX, y: event.clientY },
        );
    }

    return (
        <nav className="sidebar-nav" aria-label="Main navigation">
            {entries.map(({ page, title, command, Icon }) => (
                <button
                    key={page}
                    type="button"
                    className="nav-row"
                    data-page={page}
                    data-active={route.kind === page}
                    aria-current={route.kind === page ? "page" : undefined}
                    onClick={() => run(command)}
                >
                    <Icon className="nav-icon" />
                    <span className="nav-title">{title}</span>
                    {page === "home" ? (
                        <kbd className="nav-shortcut">{acceleratorKeys("CmdOrCtrl+N", window.veraDesktop?.platform ?? "darwin").join("")}</kbd>
                    ) : null}
                    {page === "projects" && projectWaiting ? (
                        <span className="nav-dot" role="img" aria-label="A project is waiting on you" title="A project is waiting on you" />
                    ) : null}
                    {page === "work" && waiting > 0 ? (
                        <span className="nav-count" title={`${waiting} waiting for you`}>{waiting}</span>
                    ) : null}
                </button>
            ))}
            {sidebarPages(pageServer?.pages ?? [], pinnedPages).filter((page) => page.path !== DISCOVER_PAGE_PATH || flags.discover === "on").map((page) => {
                const active = route.kind === "extension" && route.path === page.path;
                return (
                    <button
                        key={page.path}
                        type="button"
                        className="nav-row"
                        data-page="extension"
                        data-extension-page={page.path}
                        data-active={active}
                        aria-current={active ? "page" : undefined}
                        onClick={() => openPage(page)}
                        onContextMenu={(event) => openPageMenu(event, page)}
                    >
                        {page.path === NOTES_PAGE_PATH ? <NotesPageIcon className="nav-icon" /> : <PageIcon className="nav-icon" />}
                        <span className="nav-title">{page.label}</span>
                    </button>
                );
            })}
            {hasLibrary ? (
                <button type="button" className="nav-row" data-page="library"
                    data-active={route.kind === "library"} aria-current={route.kind === "library" ? "page" : undefined}
                    onClick={() => run(NAVIGATION_COMMANDS.library)}>
                    <ShelfIcon className="nav-icon" />
                    <span className="nav-title">Library</span>
                </button>
            ) : null}
            {visible.arc ? <div className="nav-group" role="group" aria-label="Arc">
                <div className="arc-nav-head">
                    <button type="button" className="nav-row" data-page="arc"
                        data-active={arcActive} aria-current={arcActive ? "page" : undefined}
                        onClick={() => visitArc()}>
                        <ArcIcon className="nav-icon" />
                        <span className="nav-title">Arc</span>
                    </button>
                    <button type="button" className="view-toggle nav-group-title arc-saved-toggle"
                        aria-label="Saved searches" title="Saved searches"
                        aria-expanded={!layout.arcGroupCollapsed} aria-controls="arc-nav-items"
                        onClick={() => dispatch({ type: "toggleArcGroup" })}>
                        <ChevronRightIcon className="view-chevron" />
                    </button>
                </div>
                <div id="arc-nav-items" className="arc-saved-list" hidden={layout.arcGroupCollapsed}>
                    {!layout.arcGroupCollapsed && savedFilterSource !== undefined ? <SavedFilterNav
                        source={savedFilterSource} route={route} visit={visitArc}
                        initialFocus={pendingFilterFocus?.source === savedFilterSource ? pendingFilterFocus : undefined} /> : null}
                </div>
            </div> : null}
        </nav>
    );
}
