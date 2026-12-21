import type { CatalogSort } from "./catalog-page-data.ts";
import { catalogProjects } from "./catalog-page-data.ts";
import { ArrowLeftIcon, CheckIcon, ChevronRightIcon, ColumnsIcon, ComposeIcon, FolderIcon, LaptopIcon, LayersIcon, ListIcon, PlusIcon, SlidersIcon } from "../../components/Icons.tsx";
import { ArcListSearch, ArcToolbarMenu } from "./TaskFilters.tsx";
import { createContext, useContext, useEffect, useMemo, useRef, useState } from "react";
import type { Epic, Project } from "../../../../../packages/arc/src/types.ts";
import type { ArcProjectsRoute, TaskScope } from "../routes.ts";
import { CatalogCompletion, CatalogTable, catalogDate, projectColumns, statusText, type CatalogColumn, type CatalogRow } from "./CatalogTable.tsx";
import { Markdown } from "../../session/Markdown.tsx";
import { ArcRecordSheet } from "./ArcRecordSheet.tsx";
import { ArcImageScope } from "./ArcDocument.tsx";
import { CatalogEpicList, loadEpicRows } from "./CatalogEpicList.tsx";
import { CatalogEditor } from "./CatalogEditor.tsx";
import { ArcNewTaskForm } from "./NewTaskForm.tsx";
import { ArcNewButton, ScreenHeading } from "./ArcHeader.tsx";
import { TaskScopeContext } from "./ScopedTaskLink.tsx";
import type { ArcSource } from "./arc-source.ts";
import { ArcPageController } from "./page-controller.ts";
import { listPagination, sameArcError, sameArcPage, useArcList, useArcPageVisibility } from "./live-controls.tsx";

export const CatalogNavigation = createContext<((route: ArcProjectsRoute) => void) | undefined>(undefined);
interface CatalogQuery { q: string; includeArchived: boolean; order: CatalogSort }
interface CatalogProps { route: ArcProjectsRoute; source: ArcSource; openTask: (id: string) => void }

function readCatalogDisplay() {
    try {
        const stored = JSON.parse(localStorage.getItem("vera.arc.catalog.display") ?? "{}");
        return {
            layout: stored.layout === "board" ? "board" as const : "list" as const,
            order: (["name", "target_date"].includes(stored.order) ? stored.order : "name") as CatalogSort,
            columns: projectColumns.filter((column) => !Array.isArray(stored.columns) || stored.columns.includes(column)),
        };
    } catch { return { layout: "list" as const, order: "name" as const, columns: [...projectColumns] }; }
}

type CatalogForm = "new" | "edit" | "task";

// Cancelling a form gives focus back to the button that opened it. A saved one leaves focus to what it opens.
function useCatalogForm() {
    const [form, setForm] = useState<CatalogForm | null>(null);
    const opener = useRef<HTMLElement | null>(null);
    useEffect(() => {
        if (form !== null) return;
        opener.current?.focus();
        opener.current = null;
    }, [form]);
    return {
        form,
        open: (next: CatalogForm) => {
            opener.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
            setForm(next);
        },
        cancel: () => setForm(null),
        finish: () => {
            opener.current = null;
            setForm(null);
        },
    };
}

export function CatalogPage(props: CatalogProps) {
    const visibility = useArcPageVisibility();
    return visibility && <Catalog {...props} visibility={visibility} />;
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
    useEffect(() => { try { localStorage.setItem("vera.arc.catalog.display", JSON.stringify({ order, columns, layout })); } catch {} }, [order, columns, layout]);
    const epic = route.epic !== undefined;
    const root = route.project === undefined;
    const name = root ? "Projects" : "Epics";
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
        visibility, query: { q: "", includeArchived: false, order: "name" }, samePage: sameArcPage, sameError: sameArcError,
        fetch: async ({ query, cursor, limit, signal }) => {
            const options = { ...query, cursor, limit };
            if (!root) return loadEpicRows(source, { ...options, project: route.project }, signal);
            const page = await catalogProjects(source, options, signal);
            return { nextCursor: page.nextCursor, items: page.items.map((item) => ({ item, done: 0, total: 0 })) };
        },
    }), [source, visibility, root, route.project]);
    const state = useArcList(list, !epic);
    useEffect(() => {
        const timer = setTimeout(() => list.setQuery({ q, includeArchived: archived, order }), 180);
        return () => clearTimeout(timer);
    }, [list, q, archived, order]);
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
    async function toggleEpicArchive() {
        if (!epic || !record || changingArchive) return;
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

    const count = epic ? progress.total : rows.length;
    const noun = epic ? "task" : root ? "project" : "epic";
    const paged = !epic && (state.backCount > 0 || !!state.page?.nextCursor);
    return <div className="arc-page-scroll"><main className="arc-page arc-workspace arc-catalog">
        {!root && <nav className="arc-catalog-crumb" aria-label="Breadcrumb"><button onClick={() => navigate({ kind: "arcProjects" })}>Arc projects</button>
            {epic && <><ChevronRightIcon /><button onClick={() => navigate({ kind: "arcProjects", project: route.project })}>{scope?.projectName}</button></>}
            <ChevronRightIcon /><span aria-current="page">{record?.name}</span></nav>}
        {epic && <button type="button" className="arc-back-projects" onClick={() => navigate({ kind: "arcProjects" })}>
            <ArrowLeftIcon />Back to Arc projects
        </button>}
        {root ? <ScreenHeading title="Arc projects" action={<ArcNewButton label="New project" onClick={() => openForm("new")} />} /> : <header className="arc-heading"><div className="arc-catalog-title">{record && <span className="arc-catalog-icon">{epic ? <LayersIcon /> : <FolderIcon />}</span>}
            <h1>{record?.name ?? "Loading..."}</h1></div><div className="actions">
            {record && <button className="ghost-btn" aria-label={epic ? "Edit epic" : "Edit project"} title={epic ? "Edit epic" : "Edit project"} onClick={() => openForm("edit")}><ComposeIcon />{epic && "Edit epic"}</button>}
            {epic && record && <button className="ghost-btn" type="button" disabled={changingArchive} onClick={() => void toggleEpicArchive()}>
                {record.archivedAt ? "Unarchive" : "Archive"}
            </button>}
            {scope && <button className={epic ? "solid-btn" : "ghost-btn"} aria-label="View tasks" onClick={() => openTasks(scope)}><ListIcon />View tasks <span>{progress.total}</span></button>}
            {!epic && record && <button className="solid-btn" onClick={() => openForm("new")}><PlusIcon />New epic</button>}
        </div></header>}
        {issue && <p role="alert">{issue} <button onClick={refresh}>Retry</button></p>}
        {record && <section className="arc-catalog-overview">
            {!epic && record.brief && <ArcImageScope><div className="arc-catalog-summary arc-read-tables"><Markdown text={record.brief} document /></div></ArcImageScope>}
            <div className="arc-catalog-facts"><span className="arc-state-label" data-status={record.archivedAt ? "archived" : record.status}>{record.archivedAt ? "Archived" : statusText(record.status)}</span>
            {epic && <><CatalogCompletion {...progress} /><span>{progress.open} open</span><span>{progress.blocked} blocked</span></>}
            {record.targetDate && <span>{catalogDate(record.targetDate)}</span>}<span aria-label={"Stored on " + record.place}><LaptopIcon /> {record.place}</span></div>
        </section>}
        {!epic && <>
            <div className="arc-work-toolbar" data-root={root || undefined}>
                {!root && <strong>{name}{state.page && <span> {rows.length}{state.page.nextCursor ? "+" : ""}</span>}</strong>}
                <ArcListSearch aria-label={"Search " + name.toLowerCase()} placeholder={"Search " + name.toLowerCase()} value={q} onChange={(event) => setQ(event.target.value)} />
                {!root && <label><input type="checkbox" checked={archived} onChange={(event) => setArchived(event.target.checked)} /> Show archived</label>}
                {root && <ArcToolbarMenu trigger={<><SlidersIcon />Display</>}>
                    <h3>Display</h3>
                    <div className="arc-pills" role="group" aria-label="Layout">{(["list", "board"] as const).map((mode) =>
                        <button key={mode} type="button" className="filter-pill" aria-pressed={layout === mode}
                            onClick={() => setLayout(mode)}>{mode === "list" ? <><ListIcon />List</> : <><ColumnsIcon />Board</>}</button>)}</div>
                    <label>Order by<select value={order} onChange={(event) => setOrder(event.target.value as CatalogSort)}><option value="name">Name</option><option value="target_date">Target date</option></select></label>
                    <h3>Properties</h3>
                    <div className="arc-pills" role="group" aria-label="Properties">{projectColumns.map((column) =>
                        <button key={column} type="button" className="filter-pill" aria-pressed={columns.includes(column)}
                            onClick={() => setColumns(projectColumns.filter((key) => key === column ? !columns.includes(key) : columns.includes(key)))}>{columns.includes(column) && <CheckIcon />}{column}</button>)}</div>
                </ArcToolbarMenu>}
            </div>
            <div key={root ? layout : "epics"} className={root ? "arc-projects-scroll" : undefined} role={root ? "region" : undefined} aria-label={root ? "Project results" : undefined} tabIndex={root ? 0 : undefined}>
            {state.error != null && <p role="alert">{String(state.error)} <button onClick={() => list.refreshNow()}>Retry</button></p>}
            {rows.length > 0 && <CatalogTable rows={rows} root={root} board={layout === "board"} columns={columns}
                open={(key) => navigate({ kind: "arcProjects", project: route.project ?? key, ...(root ? {} : { epic: key }) })} />}
            {!rows.length && !state.error && <div className="arc-catalog-empty">{state.loading ? "Loading..." : <>
                <h3>{q ? "No matching " : "No "}{name.toLowerCase()}{!q && " yet"}</h3>
                <p>{q ? (root ? "Search by name or host." : "Search by epic name or status.") :
                    (root ? "Projects bring tasks and epics together." : "Add an epic to bring related tasks together.")}</p>
                <button className="ghost-btn" onClick={() => q ? setQ("") : openForm("new")}>{q ? "Clear search" : root ? "New project" : "New epic"}</button>
            </>}</div>}
            </div>
            {listPagination(list, state, name, true)}
        </>}
        {epic && record && <section className="arc-epic-overview"><header className="arc-heading"><h2>Summary</h2>
            {!record.archivedAt && <button className="ghost-btn" onClick={() => openForm("task")}><PlusIcon />New task</button>}</header>
            <ArcImageScope><div className="arc-epic-document arc-read-tables"><Markdown text={record.brief || "No summary yet"} document /></div></ArcImageScope>
        </section>}
        {(epic ? record : state.page) && <footer className="arc-catalog-foot">{count} {noun}{count !== 1 && "s"}{paged && " on this page"}</footer>}
        {root && <CatalogEpicList source={source} visibility={visibility} openEpic={(item) => navigate({ kind: "arcProjects", project: item.project, epic: item.key })} />}
        {(edit === "edit" || edit === "new") && <CatalogEditor source={source} item={edit === "edit" ? record : undefined}
            project={edit === "new" ? route.project : epic ? route.project : undefined}
            projectName={epic ? scope?.projectName : edit === "new" ? record?.name : undefined} place={host}
            close={() => { cancelForm(); refresh(); }} saved={(item) => {
                finishForm(); refresh();
                if (edit === "new") navigate({ kind: "arcProjects", project: route.project ?? item.key, ...(root ? {} : { epic: item.key }) });
            }} />}
        {edit === "task" && scope && <ArcRecordSheet title="New task" close={cancelForm}>
            <ArcNewTaskForm source={source.taskCreate} initialScope={scope} onCreated={(id) => { finishForm(); refresh(); openTask(id); }}
                onRefresh={refresh} onCancel={cancelForm} />
        </ArcRecordSheet>}
    </main></div>;
}
