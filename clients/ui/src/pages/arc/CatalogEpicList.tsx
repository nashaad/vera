import { catalogEpics, type CatalogOptions, type CatalogSort } from "./catalog-page-data.ts";
import { CatalogDisplayMenu, catalogOrderFrom } from "./CatalogDisplay.tsx";
import { useEffect, useMemo, useRef, useState } from "react";
import type { Epic } from "../../../../../packages/arc/src/types.ts";
import type { ArcProjectsRoute } from "../routes.ts";
import { ArcListSearch } from "./TaskFilters.tsx";
import { ArcNewButton, ScreenHeading } from "./ArcHeader.tsx";
import { CatalogEditor } from "./CatalogEditor.tsx";
import { CatalogTable } from "./CatalogTable.tsx";
import type { ArcSource } from "./arc-source.ts";
import { focusSearch, useCatalogForm, useOpenedRowFocus } from "./catalog-focus.ts";
import { listPagination, sameArcError, sameArcPage, useArcList } from "./live-controls.tsx";
import { ArcPageController } from "./page-controller.ts";
import type { VisibilitySource } from "./visibility-source.ts";

interface EpicQuery { q: string; includeArchived: boolean; order: CatalogSort }

const epicDisplayKey = "vera.arc.catalog.epics.display";

function readEpicOrder(): CatalogSort {
    try {
        return catalogOrderFrom(JSON.parse(window.localStorage.getItem(epicDisplayKey) ?? "{}").order);
    } catch {
        return "name";
    }
}

export async function loadEpicRows(source: ArcSource, options: CatalogOptions, signal: AbortSignal) {
    const page = await catalogEpics(source, options, signal);
    const counts = page.items.length ? await source.epicProgress(page.items.map((epic) => epic.key), signal) : [];
    const byEpic = new Map(counts.map((progress) => [progress.epic, progress]));
    return { nextCursor: page.nextCursor, items: page.items.map((item) => {
        const progress = byEpic.get(item.key);
        return { item, done: progress?.done ?? 0, total: progress?.total ?? 0, activity: progress };
    }) };
}

type EpicRow = Awaited<ReturnType<typeof loadEpicRows>>["items"][number];

interface EpicsTabProps {
    source: ArcSource;
    visibility: VisibilitySource;
    navigate: (route: ArcProjectsRoute) => void;
}

export function EpicsTab({ source, visibility, navigate }: EpicsTabProps) {
    const [q, setQ] = useState("");
    const [search, setSearch] = useState("");
    const [archived, setArchived] = useState(false);
    const [order, setOrder] = useState<CatalogSort>(readEpicOrder);
    const { form, open: openForm, cancel: cancelForm, finish: finishForm } = useCatalogForm();
    const openedRow = useOpenedRowFocus(visibility, "data-arc-epic");
    const applied = useRef(false);
    const list = useMemo(() => new ArcPageController<EpicRow, EpicQuery>({
        query: { q: "", includeArchived: false, order }, visibility, samePage: sameArcPage, sameError: sameArcError,
        fetch: ({ query, cursor, limit, signal }) => loadEpicRows(source, { cursor, limit, q: query.q, includeArchived: query.includeArchived, order: query.order }, signal),
    }), [source, visibility]);
    const state = useArcList(list, true);
    useEffect(() => {
        const timer = setTimeout(() => setSearch(q), 180);
        return () => clearTimeout(timer);
    }, [q]);
    useEffect(() => {
        if (!applied.current) { applied.current = true; return; }
        list.setQuery({ q: search, includeArchived: archived, order });
    }, [list, search, archived, order]);
    useEffect(() => {
        try { window.localStorage.setItem(epicDisplayKey, JSON.stringify({ order })); } catch {}
    }, [order]);
    useEffect(() => {
        const reload = () => list.refreshNow();
        document.addEventListener("arc-record-closed", reload);
        return () => document.removeEventListener("arc-record-closed", reload);
    }, [list]);
    const rows = state.page?.items ?? [];
    const paged = state.backCount > 0 || !!state.page?.nextCursor;
    return <div className="arc-page-scroll" ref={openedRow.page}><main className="arc-page arc-workspace arc-catalog arc-epics-tab">
        <ScreenHeading title="Arc epics" action={<ArcNewButton label="New epic" onClick={() => openForm("new")} />} />
        <div className="arc-work-toolbar" data-root>
            <ArcListSearch aria-label="Search epics" placeholder="Search epics" value={q} onChange={(event) => setQ(event.target.value)} />
            <CatalogDisplayMenu order={order} onOrder={setOrder} archived={{ value: archived, onChange: setArchived }} />
        </div>
        {state.error != null && <p role="alert">{String(state.error)} <button onClick={() => list.refreshNow()}>Retry</button></p>}
        <div className="arc-epic-rows" role="region" aria-label="Epic results" tabIndex={0}>
            {rows.length > 0 && <CatalogTable rows={rows} root={false} board={false} directory columns={["Project", "Status", "Progress", "Created"]} open={(key) => {
                const epic = rows.find((row) => row.item.key === key)?.item;
                if (!epic) return;
                openedRow.remember(epic.key);
                navigate({ kind: "arcProjects", project: epic.project, epic: epic.key, epics: true });
            }} />}
            {!rows.length && !state.error && (state.loading ? <p role="status">Loading...</p> : <div className="arc-catalog-empty">
                <h3>{q ? "No matching epics" : "No epics yet"}</h3>
                <p>{q ? "Search by epic name, summary, project name or status." : "Add an epic to bring related tasks together."}</p>
                {q && <button className="ghost-btn" onClick={(event) => { focusSearch(event.currentTarget); setQ(""); }}>Clear search</button>}
            </div>)}
        </div>
        {listPagination(list, state, "Epics", true)}
        {state.page && <footer className="arc-catalog-foot">{rows.length} {rows.length === 1 ? "epic" : "epics"}{paged && " on this page"}</footer>}
        {form === "new" && <CatalogEditor source={source} kind="epic" place="" chooseProject={source.taskCreate} close={cancelForm} saved={(item) => {
            const epic = item as Epic;
            finishForm();
            navigate({ kind: "arcProjects", project: epic.project, epic: epic.key, epics: true });
        }} />}
    </main></div>;
}
