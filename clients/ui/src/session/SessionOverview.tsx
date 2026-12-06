import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties } from "react";

import { AgentIcon, BranchIcon, ImageIcon, LinkIcon, ListIcon, PlusIcon } from "../components/Icons.tsx";
import { usePopoverPlacement } from "../components/usePopoverPlacement.ts";
import { requestComposerAttach } from "../composer/attachRequest.ts";
import { useMenuDismiss } from "../composer/useMenuDismiss.ts";
import { CORE_CONTAINERS } from "../registry/core.ts";
import { openSubagents } from "../subagents/open.ts";
import { useViewEnvironment } from "../views/env.tsx";
import { useWorkbench } from "../workbench/context.tsx";
import type { ActiveSession } from "./activeSession.ts";
import type { Block } from "./model.ts";
import { changesTabId, MAX_OVERVIEW_CHANGE_ROWS, MAX_OVERVIEW_SOURCE_ROWS, OVERVIEW_SOURCE_PAGE, overviewEditedPaths, readRepoChanges, sessionChangesTabId, sourcePageCount, subagentOverview, subagentSummary, watchedSources, type OverviewSources, type RepoChanges } from "./overview.ts";
import { SessionIconView } from "./SessionIcon.tsx";

export function SessionOverviewButton({ session }: { readonly session: ActiveSession }) {
    const [open, setOpen] = useState(false);
    const root = useRef<HTMLDivElement>(null);
    const close = useCallback(() => setOpen(false), []);
    useMenuDismiss(open, root, close);
    const placed = usePopoverPlacement(open, root);
    return (
        <div className="overview-picker" ref={root}>
            <button
                type="button"
                className="header-button"
                aria-label="Session overview"
                aria-haspopup="dialog"
                aria-expanded={open}
                title="Session overview"
                onClick={() => setOpen(!open)}
            >
                <ListIcon />
            </button>
            {open ? <SessionOverview session={session} close={close} style={placed} /> : null}
        </div>
    );
}

interface OverviewProps {
    readonly session: ActiveSession;
    readonly close: () => void;
    readonly style: CSSProperties | undefined;
}

interface ChangesState {
    readonly repos: readonly RepoChanges[];
    readonly loading: boolean;
}

function useRepoChanges(session: ActiveSession, folder: string | undefined, paths: readonly string[]): ChangesState {
    const [state, setState] = useState<ChangesState>(() => ({ repos: [], loading: paths.length > 0 }));
    const key = paths.join("\0");
    useEffect(() => {
        if (paths.length === 0) {
            setState({ repos: [], loading: false });
            return undefined;
        }
        let current = true;
        setState({ repos: [], loading: true });
        void readRepoChanges(session.bridge, folder, paths).then((repos) => {
            if (current) setState({ repos, loading: false });
        }).catch(() => {
            if (current) setState({ repos: [], loading: false });
        });
        return () => {
            current = false;
        };
    }, [session.bridge, folder, key]);
    return state;
}

function SessionOverview({ session, close, style }: OverviewProps) {
    const blocks = useMemo<readonly Block[]>(() => [...session.watch.history, ...session.watch.live], [session.watch.history, session.watch.live]);
    const paths = useMemo(() => overviewEditedPaths(session.watch.editedPaths, blocks, session.folder), [blocks, session.folder, session.watch.editedPaths]);
    const sources = useMemo(() => watchedSources(session.watch), [session.watch]);
    const changes = useRepoChanges(session, session.folder, paths);
    const { connection } = useViewEnvironment();
    const workbench = useWorkbench();
    const { dispatch, layout } = workbench;
    const subagents = subagentOverview(connection.sessionRows ?? [], session.agentId, session.watch.background, connection.sessionRowsStale === true);
    const summary = subagentSummary(subagents);
    const showChanges = changes.loading || changes.repos.length > 0;
    // Open where the Changes tabs already live, so a center-pane place is kept.
    const changesArea = (): "center" | "rightPane" => layout.panes.center.tabs.some((tab) => tab.container.id === CORE_CONTAINERS.changes) ? "center" : "rightPane";
    // openTab refuses a hidden container, so unhide and show its location before opening or activating.
    const revealChanges = (): void => {
        const placed = layout.containers.find((container) => container.id === CORE_CONTAINERS.changes);
        if (placed === undefined) return;
        if (placed.hidden) dispatch({ type: "setContainerHidden", container: CORE_CONTAINERS.changes, hidden: false });
        dispatch({ type: "setLocationVisible", location: placed.location, visible: true });
    };
    const openChanges = (root: string): void => {
        close();
        revealChanges();
        const tab = changesTabId(root);
        dispatch({ type: "openTab", container: CORE_CONTAINERS.changes, tab, area: changesArea() });
        dispatch({ type: "activateTab", tab });
    };
    const openAllChanges = (): void => {
        close();
        const tab = sessionChangesTabId([...layout.panes.center.tabs, ...layout.panes.rightPane.tabs], CORE_CONTAINERS.changes);
        revealChanges();
        if (tab === undefined) {
            dispatch({ type: "openTab", container: CORE_CONTAINERS.changes, area: changesArea() });
        } else {
            dispatch({ type: "activateTab", tab });
        }
    };
    return (
        <div className="overview-pop" data-popover="below-end" role="dialog" aria-label="Session overview" style={style}>
            {showChanges ? <ChangesSection repos={changes.repos} loading={changes.loading} onOpen={openChanges} onViewAll={openAllChanges} /> : null}
            {summary === undefined ? null : <section className="overview-section">
                <h2 className="overview-heading">Subagents</h2>
                <button type="button" className="overview-row overview-subagents" onClick={() => { close(); openSubagents(workbench, session.agentId); }}>
                    <span className="overview-icons">
                        {subagents.rows.map((row) => <SessionIconView key={row.id} sessionId={row.id} subagent className="overview-icon" fallback={<AgentIcon className="overview-icon" />} />)}
                        {subagents.rows.length === 0 ? <AgentIcon className="overview-icon" /> : null}
                    </span>
                    <span className="overview-summary">{summary}</span>
                </button>
            </section>}
            {sources.total === 0 ? null : <SourcesSection session={session} sources={sources} />}
            {!showChanges && summary === undefined && sources.total === 0 ? <p className="overview-empty">Nothing to show yet.</p> : null}
        </div>
    );
}

function ChangesSection({ repos, loading, onOpen, onViewAll }: {
    readonly repos: readonly RepoChanges[];
    readonly loading: boolean;
    readonly onOpen: (root: string) => void;
    readonly onViewAll: () => void;
}) {
    return <section className="overview-section">
        <h2 className="overview-heading">Changes</h2>
        {loading && repos.length === 0 ? <p className="overview-empty">Reading changes…</p> : null}
        {repos.slice(0, MAX_OVERVIEW_CHANGE_ROWS).map((repo) => <button type="button" className="overview-row" key={repo.root} onClick={() => onOpen(repo.root)} title={repo.partial ? `${repo.root} (some counts are a lower bound)` : repo.root}>
            <BranchIcon className="overview-row-icon" />
            <span className="overview-label">{repo.name} · {repo.branch}</span>
            <span className="overview-totals"><span className="change-add">+{repo.added.toLocaleString()}</span><span className="change-del">-{repo.removed.toLocaleString()}</span></span>
        </button>)}
        {repos.length > MAX_OVERVIEW_CHANGE_ROWS ? <button type="button" className="overview-row overview-view-all" onClick={onViewAll}>
            <LinkIcon className="overview-row-icon" />
            <span className="overview-label">View all</span>
        </button> : null}
    </section>;
}

function SourcesSection({ session, sources }: { readonly session: ActiveSession; readonly sources: OverviewSources }) {
    const [expanded, setExpanded] = useState(false);
    const [page, setPage] = useState(0);
    const [adding, setAdding] = useState(false);
    const pages = sourcePageCount(sources);
    const start = expanded ? page * OVERVIEW_SOURCE_PAGE : 0;
    const visible = expanded ? sources.newest.slice(start, start + OVERVIEW_SOURCE_PAGE) : sources.newest.slice(0, MAX_OVERVIEW_SOURCE_ROWS);
    const add = (): void => {
        setAdding(true);
        void session.bridge.chooseImages().then((paths) => {
            if (paths.length > 0) requestComposerAttach(session.agentId, paths);
        }).catch(() => undefined).finally(() => setAdding(false));
    };
    return <section className="overview-section">
        <div className="overview-section-head">
            <h2 className="overview-heading">Sources</h2>
            <button type="button" className="overview-icon-button" aria-label="Add a source" title="Add a source" disabled={adding} onClick={add}><PlusIcon /></button>
        </div>
        {visible.map((image, index) => <div className="overview-source" key={`${image.id}:${start + index}`}>
            <span className="overview-thumb"><ImageIcon /></span>
            <span className="overview-source-name">{image.name?.split(/[\\/]/).pop() ?? `Image ${sources.total - start - index}`}</span>
        </div>)}
        {sources.total > sources.newest.length ? <p className="overview-note">Newest {sources.newest.length.toLocaleString()} of {sources.total.toLocaleString()} images</p> : null}
        {sources.total > MAX_OVERVIEW_SOURCE_ROWS ? <button type="button" className="overview-row overview-view-all" onClick={() => { setPage(0); setExpanded(!expanded); }}>
            <LinkIcon className="overview-row-icon" />
            <span className="overview-label">{expanded ? "Show less" : "View all"}</span>
        </button> : null}
        {expanded && pages > 1 ? <div className="overview-pager">
            <button type="button" className="overview-icon-button" aria-label="Previous sources" disabled={page === 0} onClick={() => setPage(page - 1)}>‹</button>
            <span className="overview-meta">{page + 1} / {pages}</span>
            <button type="button" className="overview-icon-button" aria-label="Next sources" disabled={page >= pages - 1} onClick={() => setPage(page + 1)}>›</button>
        </div> : null}
    </section>;
}
