import { catalogProjects, statusLabel, type CatalogSort } from "./catalog-page-data.ts";
import { focusSearch, useCatalogForm, useOpenedRowFocus } from "./catalog-focus.ts";
import { ArrowLeftIcon, ChevronRightIcon, ComposeIcon, FolderIcon, LaptopIcon, LayersIcon, ListIcon, PlusIcon } from "../../components/Icons.tsx";
import { ArcListSearch } from "./TaskFilters.tsx";
import { CatalogDisplayMenu, catalogOrderFrom } from "./CatalogDisplay.tsx";
import { createContext, useContext, useEffect, useMemo, useRef, useState } from "react";
import type { Epic, Project } from "../../../../../packages/arc/src/types.ts";
import type { ArcProjectsRoute, TaskScope } from "../routes.ts";
import { CatalogCompletion, CatalogTable, catalogDate, projectColumns, type CatalogColumn, type CatalogRow } from "./CatalogTable.tsx";
import { Markdown } from "../../session/Markdown.tsx";
import { ArcRecordSheet } from "./ArcRecordSheet.tsx";
import { ArcImageScope } from "./ArcDocument.tsx";
import { EpicsTab, loadEpicRows } from "./CatalogEpicList.tsx";
import { CatalogEditor } from "./CatalogEditor.tsx";
import { ArcNewTaskForm } from "./NewTaskForm.tsx";
import { ArcNewButton, ScreenHeading } from "./ArcHeader.tsx";
import { TaskScopeContext } from "./ScopedTaskLink.tsx";
import type { ArcSource } from "./arc-source.ts";
import { ArcPageController } from "./page-controller.ts";
import { listPagination, sameArcError, sameArcPage, useArcList, useArcPageVisibility, useOnShownAgain } from "./live-controls.tsx";

export const CatalogNavigation = createContext<((route: ArcProjectsRoute) => void) | undefined>(undefined);
interface CatalogQuery { q: string; includeArchived: boolean; order: CatalogSort }
interface CatalogProps { route: ArcProjectsRoute; source: ArcSource; openTask: (id: string) => void }

function readCatalogDisplay() {
    try {
        const stored = JSON.parse(window.localStorage.getItem("vera.arc.catalog.display") ?? "{}");
        const saved: readonly string[] = Array.isArray(stored.columns) ? stored.columns : projectColumns;
        // Blobs saved before version 2 lack Created; it shows once, and version 2 keeps the user's choice.
        const shown = stored.version === 2 ? saved : [...saved, "Created"];
        return {
            layout: stored.layout === "board" ? "board" as const : "list" as const,
            order: catalogOrderFrom(stored.order),
            columns: projectColumns.filter((column) => shown.includes(column)),
        };
    } catch { return { layout: "list" as const, order: "name" as const, columns: [...projectColumns] }; }
}

export function CatalogPage(props: CatalogProps) {
    const visibility = useArcPageVisibility();
    const navigate = useContext(CatalogNavigation)!;
    if (!visibility) return null;
    if (props.route.epics === true && props.route.project === undefined) {
        return <EpicsTab source={props.source} visibility={visibility} navigate={navigate} />;
    }
    return <Catalog {...props} visibility={visibility} />;
}

function Catalog({ route, source, openTask, visibility }: CatalogProps & { visibility: NonNullable<ReturnType<typeof useArcPageVisibility>> }) {
    const navigate = useContext(CatalogNavigation)!;
    const openTasks = useContext(TaskScopeContext)!;
    const [record, setRecord] = useState<Project>();
    const [changingArchive, setChangingArchive] = useState(false);
    const [host, setHost] = useState("");
    const [issue, setIssue] = useState("");
    const { form: edit, open: openForm, cancel: cancelForm, finish: finishForm } = useCatalogForm();
    const [version, setVersion] = useState(0);
    const [q, setQ] = useState("");
    const [archived, setArchived] = useState(false);
    const [initial] = useState(readCatalogDisplay);
    const [order, setOrder] = useState<CatalogSort>(initial.order);
    const [columns, setColumns] = useState<readonly CatalogColumn[]>(initial.columns);
    const [progress, setProgress] = useState({ done: 0, total: 0, open: 0, blocked: 0 });
    const [layout, setLayout] = useState<"list" | "board">(initial.layout);
    useEffect(() => { try { window.localStorage.setItem("vera.arc.catalog.display", JSON.stringify({ version: 2, order, columns, layout })); } catch {} }, [order, columns, layout]);
    const epic = route.epic !== undefined;
    const root = route.project === undefined;
    const name = root ? "Projects" : "Epics";
    const openedRow = useOpenedRowFocus(visibility, root ? "data-arc-project" : "data-arc-epic");
    // A page kept behind one of its records reads its own record again on the way back.
    useOnShownAgain(visibility, () => setVersion((value) => value + 1));
    useEffect(() => {
        let current = true;
        setIssue("");
        const load = async () => {
            const state = await source.status();
            const result = epic ? await source.getEpic(route.epic!) : root ? undefined : await source.getProject(route.project!);
            if (result) {
                const stats = epic ? (await source.epicProgress([result.key]))[0] : (await source.projectProgress([result.key]))[0];
                if (current && stats) setProgress({ ...stats, open: "open" in stats ? Number(stats.open) : 0, blocked: "blocked" in stats ? Number(stats.blocked) : 0 });
            }
            if (!root && !result) throw new Error("Record not found.");
            if (current) { setRecord(result ?? undefined); if (state.state === "ready") setHost(state.place); }
        };
        void load().catch((error) => { if (current) setIssue(String(error)); });
        return () => { current = false; };
    }, [source, route.project, route.epic, root, epic, version]);
    const list = useMemo(() => new ArcPageController<CatalogRow, CatalogQuery>({
        visibility, query: { q: "", includeArchived: false, order: initial.order }, samePage: sameArcPage, sameError: sameArcError,
        fetch: async ({ query, cursor, limit, signal }) => {
            const options = { ...query, cursor, limit };
            if (!root) return loadEpicRows(source, { ...options, project: route.project }, signal);
            const page = await catalogProjects(source, options, signal);
            return { nextCursor: page.nextCursor, items: page.items.map((item) => ({ item, done: 0, total: 0 })) };
        },
    }), [source, visibility, root, route.project]);
    const state = useArcList(list, !epic);
    const [search, setSearch] = useState("");
    const applied = useRef(false);
    useEffect(() => {
        const timer = setTimeout(() => setSearch(q), 180);
        return () => clearTimeout(timer);
    }, [q]);
    useEffect(() => {
        if (!applied.current) { applied.current = true; return; }
        list.setQuery({ q: search, includeArchived: archived, order });
    }, [list, search, archived, order]);
    function refresh() { setVersion((value) => value + 1); list.refreshNow(); }
    useEffect(() => {
        const reload = () => { setVersion((value) => value + 1); list.refreshNow(); };
        document.addEventListener("arc-record-closed", reload);
        return () => document.removeEventListener("arc-record-closed", reload);
    }, [list]);
    const scope: TaskScope | undefined = record && route.project !== undefined ? {
        project: route.project, projectName: epic ? (record as Epic).projectName : record.name,
        ...(epic && { epic: record.key, epicName: record.name }),
    } : undefined;
    const archiveButton = useRef<HTMLButtonElement>(null);
    const refocusArchive = useRef(false);
    useEffect(() => {
        if (changingArchive || !refocusArchive.current) return;
        refocusArchive.current = false;
        // The button lost focus when it was disabled. Focus taken elsewhere since then stays there.
        if (document.activeElement === document.body) archiveButton.current?.focus();
    }, [changingArchive]);
    async function toggleEpicArchive() {
        if (!epic || !record || changingArchive) return;
        refocusArchive.current = true;
        setChangingArchive(true);
        setIssue("");
        try {
            const next = record.archivedAt ? await source.unarchiveEpic(record.key) : await source.archiveEpic(record.key);
            setRecord(next);
            refresh();
        } catch (error) {
            setIssue(String(error));
        } finally {
            setChangingArchive(false);
        }
    }
    const rows = state.page?.items ?? [];

    const tabRoute: ArcProjectsRoute = route.epics ? { kind: "arcProjects", epics: true } : { kind: "arcProjects" };
    const backRoute: ArcProjectsRoute = route.epics ? tabRoute : { kind: "arcProjects", project: route.project };
    const backLabel = route.epics ? "Back to Epics" : "Back to " + (scope?.projectName ?? "project");
    const formKind = epic || (edit === "new" && !root) ? "epic" : "project";
    const count = epic ? progress.total : rows.length;
    const noun = epic ? "task" : root ? "project" : "epic";
    const paged = !epic && (state.backCount > 0 || !!state.page?.nextCursor);
    const results = <>
        {state.error != null && <p role="alert">{String(state.error)} <button onClick={() => list.refreshNow()}>Retry</button></p>}
        {rows.length > 0 && <CatalogTable rows={rows} root={root} board={layout === "board"} columns={columns}
            open={(key) => {
                openedRow.remember(key);
                navigate({ kind: "arcProjects", project: route.project ?? key, ...(root ? {} : { epic: key }) });
            }} />}
        {!rows.length && !state.error && <div className="arc-catalog-empty">{state.loading ? "Loading..." : <>
            <h3>{q ? "No matching " : "No "}{name.toLowerCase()}{!q && " yet"}</h3>
            <p>{q ? (root ? "Search by name, summary, host or status." : "Search by epic name, summary or status.") :
                (root ? "Projects bring tasks and epics together." : "Add an epic to bring related tasks together.")}</p>
            <button className="ghost-btn" onClick={(event) => {
                if (!q) return openForm("new");
                focusSearch(event.currentTarget);
                setQ("");
            }}>{q ? "Clear search" : root ? "New project" : "New epic"}</button>
        </>}</div>}
    </>;
    return <div className="arc-page-scroll" ref={openedRow.page}><main className="arc-page arc-workspace arc-catalog">
        {!root && <nav className="arc-catalog-crumb" aria-label="Breadcrumb"><button onClick={() => navigate(tabRoute)}>{route.epics ? "Arc epics" : "Arc projects"}</button>
            {epic && !route.epics && <><ChevronRightIcon /><button onClick={() => navigate({ kind: "arcProjects", project: route.project })}>{scope?.projectName}</button></>}
            <ChevronRightIcon /><span aria-current="page">{record?.name}</span></nav>}
        {epic && <button type="button" className="arc-back-projects" onClick={() => navigate(backRoute)}>
            <ArrowLeftIcon />{backLabel}
        </button>}
        {root ? <ScreenHeading title="Arc projects" action={<ArcNewButton label="New project" onClick={() => openForm("new")} />} /> : <header className="arc-heading"><div className="arc-catalog-title">{record && <span className="arc-catalog-icon">{epic ? <LayersIcon /> : <FolderIcon />}</span>}
            <h1>{record?.name ?? "Loading..."}</h1></div><div className="actions">
            {record && <button className="ghost-btn" aria-label={epic ? "Edit epic" : "Edit project"} title={epic ? "Edit epic" : "Edit project"} onClick={() => openForm("edit")}><ComposeIcon />{epic && "Edit epic"}</button>}
            {epic && record && <button ref={archiveButton} className="ghost-btn" type="button" disabled={changingArchive} onClick={() => void toggleEpicArchive()}>
                {record.archivedAt ? "Unarchive" : "Archive"}
            </button>}
            {scope && <button className={epic ? "solid-btn" : "ghost-btn"} aria-label="View tasks" onClick={() => openTasks(scope)}><ListIcon />View tasks <span>{progress.total}</span></button>}
            {!epic && record && <button className="solid-btn" onClick={() => openForm("new")}><PlusIcon />New epic</button>}
        </div></header>}
        {issue && <p role="alert">{issue} <button onClick={refresh}>Retry</button></p>}
        {record && <section className="arc-catalog-overview">
            {!epic && record.brief && <ArcImageScope><div className="arc-catalog-summary arc-read-tables"><Markdown text={record.brief} document /></div></ArcImageScope>}
            <div className="arc-catalog-facts"><span className="arc-state-label" data-status={record.archivedAt ? "archived" : record.status}>{statusLabel(record)}</span>
            {epic && <><CatalogCompletion {...progress} /><span>{progress.open} open</span><span>{progress.blocked} blocked</span></>}
            {record.targetDate && <span>{catalogDate(record.targetDate)}</span>}<span aria-label={"Stored on " + record.place}><LaptopIcon /> {record.place}</span></div>
        </section>}
        {!epic && <>
            <div className="arc-work-toolbar" data-root={root || undefined}>
                {!root && <strong>{name}{state.page && <span> {rows.length}{state.page.nextCursor ? "+" : ""}</span>}</strong>}
                <ArcListSearch aria-label={"Search " + name.toLowerCase()} placeholder={"Search " + name.toLowerCase()} value={q} onChange={(event) => setQ(event.target.value)} />
                {!root && <label><input type="checkbox" checked={archived} onChange={(event) => setArchived(event.target.checked)} /> Show archived</label>}
                {root && <CatalogDisplayMenu order={order} onOrder={setOrder}
                    layout={{ value: layout, onChange: setLayout }}
                    properties={{ choices: projectColumns, value: columns, onChange: setColumns }} />}
            </div>
            <div>{results}</div>
            {listPagination(list, state, name, true)}
        </>}
        {epic && record && <section className="arc-epic-overview"><header className="arc-heading"><h2>Summary</h2>
            {!record.archivedAt && <button className="ghost-btn" onClick={() => openForm("task")}><PlusIcon />New task</button>}</header>
            <ArcImageScope><div className="arc-epic-document arc-read-tables"><Markdown text={record.brief || "No summary yet"} document /></div></ArcImageScope>
        </section>}
        {(epic ? record : state.page) && <footer className="arc-catalog-foot">{count} {noun}{count !== 1 && "s"}{paged && " on this page"}</footer>}
        {(edit === "edit" || edit === "new") && <CatalogEditor source={source} kind={formKind} item={edit === "edit" ? record : undefined}
            project={edit === "new" ? route.project : epic ? route.project : undefined}
            projectName={epic ? scope?.projectName : edit === "new" ? record?.name : undefined} place={host}
            close={() => { cancelForm(); refresh(); }} saved={(item) => {
                if (edit === "new") finishForm(); else cancelForm();
                refresh();
                if (edit === "new") navigate({ kind: "arcProjects", project: route.project ?? item.key, ...(root ? {} : { epic: item.key }) });
            }} />}
        {edit === "task" && scope && <ArcRecordSheet title="New task" close={cancelForm}>
            <ArcNewTaskForm source={source.taskCreate} initialScope={scope} onCreated={(id) => { finishForm(); refresh(); openTask(id); }}
                onRefresh={refresh} onCancel={cancelForm} />
        </ArcRecordSheet>}
    </main></div>;
}
