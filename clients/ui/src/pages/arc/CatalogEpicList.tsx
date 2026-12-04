import { catalogEpics, type CatalogOptions } from "./catalog-page-data.ts";
import { useMemo } from "react";
import type { ArcEpicSummary } from "../../../../../packages/arc/src/types.ts";
import { CatalogTable } from "./CatalogTable.tsx";
import type { ArcSource } from "./arc-source.ts";
import { listPagination, sameArcError, sameArcPage, useArcList } from "./live-controls.tsx";
import { ArcPageController, type ArcPageVisibility } from "./page-controller.ts";

interface CatalogEpicListProps {
    source: ArcSource;
    visibility: ArcPageVisibility;
    openEpic: (epic: ArcEpicSummary) => void;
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

export function CatalogEpicList({ source, visibility, openEpic }: CatalogEpicListProps) {
    const list = useMemo(() => new ArcPageController<EpicRow, boolean>({
        query: false, visibility, samePage: sameArcPage, sameError: sameArcError,
        fetch: ({ cursor, limit, signal, query }) => loadEpicRows(source, { cursor, limit, includeArchived: query, order: "name" }, signal),
    }), [source, visibility]);
    const state = useArcList(list, true);
    const epics = state.page?.items ?? [];
    return <section className="arc-epic-directory" aria-labelledby="arc-all-epics-title">
        <header className="arc-epic-directory-head">
            <h2 id="arc-all-epics-title">Epics</h2>
            <label><input type="checkbox" checked={state.query} onChange={(event) => list.setQuery(event.target.checked)} /> Show archived</label>
        </header>
        {state.error != null && <p role="alert">{String(state.error)} <button type="button" onClick={() => list.refreshNow()}>Retry</button></p>}
        <div className="arc-epic-rows" role="region" aria-label="Epic results" tabIndex={0}>
            {epics.length ? <CatalogTable rows={epics} root={false} board={false}
                directory columns={["Project", "Status", "Progress"]} open={(key) => {
                    const epic = epics.find((row) => row.item.key === key)?.item;
                    if (epic) openEpic(epic);
                }} /> : !state.error && <p className="arc-catalog-foot">{state.loading ? "Loading..." : "No epics yet"}</p>}
        </div>
        {listPagination(list, state, "Epics", true)}
        {state.page && epics.length > 0 && <footer className="arc-catalog-foot">{epics.length} {epics.length === 1 ? "epic" : "epics"}{(state.backCount > 0 || state.page.nextCursor) && " on this page"}</footer>}
    </section>;
}
