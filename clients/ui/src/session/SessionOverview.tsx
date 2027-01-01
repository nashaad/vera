import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties } from "react";

import { AgentIcon, BranchIcon, ImageIcon, LinkIcon, ListIcon, PlusIcon } from "../components/Icons.tsx";
import { usePopoverPlacement } from "../components/usePopoverPlacement.ts";
import { requestComposerPick } from "../composer/attachRequest.ts";
import { useMenuDismiss } from "../composer/useMenuDismiss.ts";
import { canOpenTab } from "../layout/resolve.ts";
import { showToast } from "../overlays/toasts.ts";
import { CORE_CONTAINERS } from "../registry/core.ts";
import { openSubagents } from "../subagents/open.ts";
import { useViewEnvironment } from "../views/env.tsx";
import { useWorkbench } from "../workbench/context.tsx";
import type { ActiveSession } from "./activeSession.ts";
import { HOST_CAPABILITY_AGENT_OVERVIEW, type Block, type SentImage } from "./model.ts";
import { changesTabId, editedPaths, MAX_OVERVIEW_CHANGE_ROWS, MAX_OVERVIEW_SOURCE_ROWS, OVERVIEW_SOURCE_PAGE, readRepoChanges, resolveEditedPaths, sessionChangesTabId, sentImages, sourcePageCount, subagentOverview, subagentSummary, type RepoChanges, type RepoChangesResult } from "./overview.ts";
import { SessionIconView } from "./SessionIcon.tsx";
import { sessionOverviewRequest } from "./wire.ts";

const OVERVIEW_REQUEST_TIMEOUT_MS = 5_000;
const MAX_OVERVIEW_EDITS = 1_000;
// A few visited pages stay warm; the rest are read again, so memory does not grow with paging.
const MAX_CACHED_SOURCE_PAGES = 3;

let overviewRequestCounter = 0;

interface PendingOverview {
    readonly id: string;
    readonly page: number;
    readonly edits: boolean;
}

interface OverviewData {
    readonly sources: readonly SentImage[];
    readonly sourceTotal: number;
    readonly editedPaths: readonly string[];
    readonly editedPathTotal: number;
}

export function SessionOverviewButton({ session }: { readonly session: ActiveSession }) {
    const [open, setOpen] = useState(false);
    const root = useRef<HTMLDivElement>(null);
    const button = useRef<HTMLButtonElement>(null);
    const close = useCallback(() => setOpen(false), []);
    useMenuDismiss(open, root, close);
    const placed = usePopoverPlacement(open, root);
    useEffect(() => {
        if (!open) return undefined;
        root.current?.querySelector<HTMLElement>(".overview-pop")?.focus();
        return () => {
            if (button.current?.isConnected === true) button.current.focus();
        };
    }, [open]);
    return (
        <div className="overview-picker" ref={root}>
            <button
                ref={button}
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
    readonly truncated: boolean;
}

function useRepoChanges(session: ActiveSession, folder: string | undefined, paths: readonly string[], pathsTruncated: boolean): ChangesState {
    const [state, setState] = useState<ChangesState>(() => ({ repos: [], loading: paths.length > 0, truncated: pathsTruncated }));
    const key = paths.join("\0");
    useEffect(() => {
        if (paths.length === 0) {
            setState({ repos: [], loading: false, truncated: pathsTruncated });
            return undefined;
        }
        let current = true;
        // Keep the rows already on screen while the next read runs, so a new edit does not blank the section.
        setState((previous) => ({ ...previous, loading: true }));
        void readRepoChanges(session.bridge, folder, paths).then((result: RepoChangesResult) => {
            if (current) setState({ repos: result.repos, loading: false, truncated: result.truncated || pathsTruncated });
        }).catch(() => {
            if (current) setState((previous) => ({ ...previous, loading: false }));
        });
        return () => {
            current = false;
        };
    }, [session.bridge, folder, key, pathsTruncated]);
    return state;
}

function rememberPage(
    pages: ReadonlyMap<number, readonly SentImage[]>,
    page: number,
    sources: readonly SentImage[],
): ReadonlyMap<number, readonly SentImage[]> {
    const next = new Map(pages);
    next.delete(page);
    next.set(page, sources);
    while (next.size > MAX_CACHED_SOURCE_PAGES) {
        const oldest = next.keys().next().value;
        if (oldest === undefined) break;
        next.delete(oldest);
    }
    return next;
}

function SessionOverview({ session, close, style }: OverviewProps) {
    const blocks = useMemo<readonly Block[]>(() => [...session.watch.history, ...session.watch.live], [session.watch.history, session.watch.live]);
    const fallbackPaths = useMemo(() => resolveEditedPaths(editedPaths(blocks, session.folder), undefined), [blocks, session.folder]);
    const fallbackSources = useMemo(() => sentImages(blocks), [blocks]);
    const supported = session.watch.capabilities.includes(HOST_CAPABILITY_AGENT_OVERVIEW);
    const [data, setData] = useState<OverviewData>();
    const [pages, setPages] = useState<ReadonlyMap<number, readonly SentImage[]>>(() => new Map());
    const [pending, setPending] = useState<PendingOverview>();
    const [failed, setFailed] = useState(false);
    const [pageFailed, setPageFailed] = useState(false);
    const [expanded, setExpanded] = useState(false);
    const [page, setPage] = useState(0);
    const [refreshFirst, setRefreshFirst] = useState(false);
    const knownTotal = useRef<number | undefined>(undefined);
    const requestCount = useRef(0);
    const send = useRef(session.send);
    send.current = session.send;
    const request = useCallback((targetPage: number, edits: boolean): void => {
        if (pending !== undefined) return;
        overviewRequestCounter += 1;
        const id = `overview-${overviewRequestCounter.toString(36)}`;
        setPageFailed(false);
        setPending({ id, page: targetPage, edits });
        send.current(sessionOverviewRequest(id, {
            sourceOffset: targetPage * OVERVIEW_SOURCE_PAGE,
            sourceLimit: OVERVIEW_SOURCE_PAGE,
            editLimit: edits ? MAX_OVERVIEW_EDITS : 0,
        }));
    }, [pending]);
    const initialRequested = useRef(false);
    useEffect(() => {
        if (!supported || initialRequested.current) return;
        initialRequested.current = true;
        request(0, true);
    }, [supported, request]);
    useEffect(() => {
        const reply = session.watch.overview;
        if (pending === undefined || reply === undefined || reply.requestId !== pending.id) return;
        setPending(undefined);
        if (reply.failed) {
            if (pending.page === 0) setFailed(true);
            else setPageFailed(true);
            return;
        }
        setFailed(false);
        if (pending.edits) {
            knownTotal.current = reply.sourceTotal;
            setData({
                sources: reply.sources,
                sourceTotal: reply.sourceTotal,
                editedPaths: resolveEditedPaths(reply.editedPaths, session.folder),
                editedPathTotal: reply.editedPathTotal,
            });
        } else {
            const totalChanged = knownTotal.current !== undefined && knownTotal.current !== reply.sourceTotal;
            knownTotal.current = reply.sourceTotal;
            setData((current) => current === undefined ? current : {
                ...current,
                sources: pending.page === 0 ? reply.sources : current.sources,
                sourceTotal: reply.sourceTotal,
            });
            if (totalChanged) {
                // Offsets moved under the cached pages; read the first page again unless this reply is it.
                setPages(new Map());
                setPage(0);
                if (pending.page !== 0) setRefreshFirst(true);
            } else {
                setPages((current) => rememberPage(current, pending.page, reply.sources));
            }
        }
    }, [pending, session.watch.overview, session.folder]);
    useEffect(() => {
        if (!refreshFirst || pending !== undefined || !supported || failed) return;
        setRefreshFirst(false);
        request(0, false);
    }, [refreshFirst, pending, supported, failed, request]);
    useEffect(() => {
        if (pending === undefined) return undefined;
        const timer = window.setTimeout(() => {
            setPending(undefined);
            if (pending.page === 0) setFailed(true);
            else setPageFailed(true);
        }, OVERVIEW_REQUEST_TIMEOUT_MS);
        return () => window.clearTimeout(timer);
    }, [pending]);
    useEffect(() => {
        setPageFailed(false);
    }, [page]);
    useEffect(() => {
        if (!expanded || pending !== undefined || page === 0 || pageFailed) return;
        if (!supported || failed || data === undefined || pages.has(page)) return;
        request(page, false);
    }, [expanded, pending, page, pageFailed, supported, failed, data, pages, request]);
    const remote = supported && !failed && data !== undefined;
    const paths = data?.editedPaths ?? fallbackPaths;
    const pathsTruncated = remote && data.editedPathTotal > data.editedPaths.length;
    const sourceTotal = remote ? data.sourceTotal : fallbackSources.total;
    const pageCount = sourcePageCount(sourceTotal);
    useEffect(() => {
        if (page > pageCount - 1) setPage(pageCount - 1);
    }, [page, pageCount]);
    const firstPage = remote ? data.sources : fallbackSources.newest;
    const pageRows = remote
        ? (page === 0 ? data.sources : pages.get(page) ?? [])
        : fallbackSources.newest.slice(page * OVERVIEW_SOURCE_PAGE, (page + 1) * OVERVIEW_SOURCE_PAGE);
    const visible = expanded ? pageRows : firstPage.slice(0, MAX_OVERVIEW_SOURCE_ROWS);
    const sourcePageLoading = pending !== undefined && pending.page === page && page !== 0;
    let shownPrefix = remote ? data.sources.length : sourceTotal;
    if (remote) {
        for (let index = 1; index <= page; index += 1) {
            const cached = pages.get(index);
            if (cached === undefined) break;
            shownPrefix += cached.length;
        }
    }
    const changes = useRepoChanges(session, session.folder, paths, pathsTruncated);
    const { connection } = useViewEnvironment();
    const workbench = useWorkbench();
    const { dispatch, layout } = workbench;
    const subagents = subagentOverview(connection.sessionRows ?? [], session.agentId, session.watch.background, connection.sessionRowsStale === true);
    const summary = subagentSummary(subagents);
    const showChanges = changes.loading || changes.repos.length > 0 || changes.truncated;
    const viewAllChanges = changes.repos.length > MAX_OVERVIEW_CHANGE_ROWS || changes.truncated;
    // Open where the Changes tabs already live, so a center-pane place is kept.
    const changesArea = (): "center" | "rightPane" => layout.panes.center.tabs.some((tab) => tab.container.id === CORE_CONTAINERS.changes) ? "center" : "rightPane";
    const changesTabOpen = (tab: string): boolean => [...layout.panes.center.tabs, ...layout.panes.rightPane.tabs].some((open) => open.id === tab);
    // openTab refuses a hidden container, so unhide it and, when every view was hidden, show them.
    const revealChanges = (): void => {
        const placed = layout.containers.find((container) => container.id === CORE_CONTAINERS.changes);
        if (placed === undefined) return;
        if (!placed.shown) dispatch({ type: "setContainerHidden", container: CORE_CONTAINERS.changes, hidden: false });
        dispatch({ type: "setLocationVisible", location: placed.location, visible: true });
    };
    // A repository row has nowhere to open while Changes is docked outside the content area.
    const changesInContentArea = (): boolean => layout.containers.some((container) =>
        container.id === CORE_CONTAINERS.changes && container.location === "rightPane");
    // revealChanges unhides the container first, so allowHidden keeps the real tab limits without the stale shown flag.
    const canOpenChanges = (area: "center" | "rightPane"): boolean =>
        canOpenTab(layout, CORE_CONTAINERS.changes, area, { allowHidden: true });
    const refuseFullPane = (area: "center" | "rightPane"): void => {
        showToast(`Close a tab in the ${area === "center" ? "center" : "right"} pane to open Changes.`, "danger");
    };
    const openChanges = (root: string): void => {
        if (!changesInContentArea()) return;
        close();
        const tab = changesTabId(root);
        if (changesTabOpen(tab)) {
            revealChanges();
            dispatch({ type: "activateTab", tab });
            return;
        }
        const area = changesArea();
        if (!canOpenChanges(area)) {
            refuseFullPane(area);
            return;
        }
        revealChanges();
        dispatch({ type: "openTab", container: CORE_CONTAINERS.changes, tab, area });
        dispatch({ type: "activateTab", tab });
    };
    const openAllChanges = (): void => {
        if (!changesInContentArea()) return;
        close();
        const tab = sessionChangesTabId([...layout.panes.center.tabs, ...layout.panes.rightPane.tabs], CORE_CONTAINERS.changes);
        if (tab !== undefined) {
            revealChanges();
            dispatch({ type: "activateTab", tab });
            return;
        }
        const area = changesArea();
        if (!canOpenChanges(area)) {
            refuseFullPane(area);
            return;
        }
        revealChanges();
        dispatch({ type: "openTab", container: CORE_CONTAINERS.changes, area });
    };
    return (
        <div className="overview-pop" data-popover="below-end" role="dialog" aria-label="Session overview" style={style} tabIndex={-1}>
            {showChanges ? <ChangesSection repos={changes.repos} loading={changes.loading} viewAll={viewAllChanges} onOpen={openChanges} onViewAll={openAllChanges} /> : null}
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
            {sourceTotal === 0 ? null : <SourcesSection
                session={session}
                rows={visible}
                total={sourceTotal}
                shownPrefix={shownPrefix}
                expanded={expanded}
                page={page}
                pages={pageCount}
                loading={sourcePageLoading}
                onToggle={() => { setExpanded(!expanded); setPage(0); }}
                onPage={setPage}
            />}
            {!showChanges && summary === undefined && sourceTotal === 0 ? <p className="overview-empty">Nothing to show yet.</p> : null}
        </div>
    );
}

function ChangesSection({ repos, loading, viewAll, onOpen, onViewAll }: {
    readonly repos: readonly RepoChanges[];
    readonly loading: boolean;
    readonly viewAll: boolean;
    readonly onOpen: (root: string) => void;
    readonly onViewAll: () => void;
}) {
    return <section className="overview-section">
        <h2 className="overview-heading">Changes</h2>
        {loading && repos.length === 0 ? <p className="overview-empty">Reading changes…</p> : null}
        {repos.slice(0, MAX_OVERVIEW_CHANGE_ROWS).map((repo) => <button type="button" className={repo.unavailable === undefined ? "overview-row" : "overview-row overview-row-refused"} key={repo.root} onClick={() => onOpen(repo.root)} title={repo.partial ? `${repo.root} (some counts are a lower bound)` : repo.root}>
            <BranchIcon className="overview-row-icon" />
            <span className="overview-label">{repo.name} · {repo.branch}</span>
            {repo.unavailable === undefined
                ? <span className="overview-totals"><span className="change-add">+{repo.added.toLocaleString()}</span><span className="change-del">-{repo.removed.toLocaleString()}</span></span>
                : <span className="overview-row-reason">{repo.unavailable}</span>}
        </button>)}
        {viewAll ? <button type="button" className="overview-row overview-view-all" onClick={onViewAll}>
            <LinkIcon className="overview-row-icon" />
            <span className="overview-label">View all</span>
        </button> : null}
    </section>;
}

function SourcesSection({ session, rows, total, shownPrefix, expanded, page, pages, loading, onToggle, onPage }: {
    readonly session: ActiveSession;
    readonly rows: readonly SentImage[];
    readonly total: number;
    readonly shownPrefix: number;
    readonly expanded: boolean;
    readonly page: number;
    readonly pages: number;
    readonly loading: boolean;
    readonly onToggle: () => void;
    readonly onPage: (page: number) => void;
}) {
    return <section className="overview-section">
        <div className="overview-section-head">
            <h2 className="overview-heading">Sources</h2>
            <button
                type="button"
                className="overview-icon-button"
                aria-label="Add a source"
                title={session.attachEnabled ? "Add a source" : "The composer is not ready to attach files"}
                disabled={!session.attachEnabled}
                onClick={() => requestComposerPick(session.agentId)}
            ><PlusIcon /></button>
        </div>
        {rows.map((image, index) => <div className="overview-source" key={`${image.id}:${page}:${index}`}>
            <span className="overview-thumb"><ImageIcon /></span>
            <span className="overview-source-name">{image.name?.split(/[\\/]/).pop() ?? `Image ${total - page * OVERVIEW_SOURCE_PAGE - index}`}</span>
        </div>)}
        {loading ? <p className="overview-empty">Reading sources…</p> : null}
        {total > shownPrefix ? <p className="overview-note">Newest {shownPrefix.toLocaleString()} of {total.toLocaleString()} images</p> : null}
        {total > MAX_OVERVIEW_SOURCE_ROWS ? <button type="button" className="overview-row overview-view-all" onClick={onToggle}>
            <LinkIcon className="overview-row-icon" />
            <span className="overview-label">{expanded ? "Show less" : "View all"}</span>
        </button> : null}
        {expanded && pages > 1 ? <div className="overview-pager">
            <button type="button" className="overview-icon-button" aria-label="Previous sources" disabled={page === 0 || loading} onClick={() => onPage(page - 1)}>‹</button>
            <span className="overview-meta">{page + 1} / {pages}</span>
            <button type="button" className="overview-icon-button" aria-label="Next sources" disabled={page >= pages - 1 || loading} onClick={() => onPage(page + 1)}>›</button>
        </div> : null}
    </section>;
}
