import { useEffect, useMemo, useState } from "react";

import type { QueueDirection, QueueListOptions } from "../../../../../packages/arc/src/types.ts";
import { ArcProjectPicker, type ArcProjectPickerChoice } from "./ProjectPicker.tsx";
import { TaskViewNavigation } from "./TaskViewNavigation.tsx";
import { ArcSourceError, type ArcSource } from "./arc-source.ts";
import { listPagination, sameArcError, sameArcPage, useArcList, useArcPageVisibility } from "./live-controls.tsx";
import { ArcPageController, type ArcPageVisibility } from "./page-controller.ts";
import { notifyQueueChanged, QUEUE_CHANGED } from "./queue-events.ts";
import type { ArcTaskRow } from "./types.ts";

interface QueuePageProps {
    source: ArcSource;
    onOpenTask: (id: string) => void;
}

export function QueuePage(props: QueuePageProps) {
    const visibility = useArcPageVisibility();
    if (!visibility) return <div className="arc-empty" role="status">Queue not loaded.</div>;
    return <VisibleQueue {...props} visibility={visibility} />;
}

function VisibleQueue({ source, onOpenTask, visibility }: QueuePageProps & { visibility: ArcPageVisibility }) {
    const [project, setProject] = useState<ArcProjectPickerChoice | null>(null);
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState("");
    const projects = useMemo(() => ({
        listProjects: (options: Parameters<ArcSource["taskCreate"]["listProjects"]>[0]) =>
            source.taskCreate.listProjects({ ...options, includeArchived: true }),
    }), [source]);
    const controller = useMemo(() => new ArcPageController<ArcTaskRow, QueueListOptions>({
        query: {}, limit: 25, visibility, samePage: sameArcPage, sameError: sameArcError,
        fetch: (request) => source.loadQueue(request),
    }), [source, visibility]);
    const state = useArcList(controller, true);
    useEffect(() => {
        const refresh = () => controller.refreshNow();
        document.addEventListener(QUEUE_CHANGED, refresh);
        document.addEventListener("arc-record-closed", refresh);
        return () => {
            document.removeEventListener(QUEUE_CHANGED, refresh);
            document.removeEventListener("arc-record-closed", refresh);
        };
    }, [controller]);
    const changeProject = (choice: ArcProjectPickerChoice | null) => {
        setProject(choice);
        setError("");
        controller.setQuery(choice === null ? {} : { project: choice.key });
    };
    const changeQueue = async (ref: string, direction: QueueDirection | "remove") => {
        if (busy) return;
        setBusy(true);
        setError("");
        try {
            if (direction === "remove") await source.dequeueTask(ref);
            else await source.moveQueuedTask(ref, direction, project?.key);
            notifyQueueChanged(direction === "remove" ? ref : undefined);
        } catch (cause) {
            if (cause instanceof ArcSourceError && cause.outcomeUnknown) notifyQueueChanged(direction === "remove" ? ref : undefined);
            setError(cause instanceof Error ? cause.message : "Could not update the queue.");
        } finally {
            setBusy(false);
        }
    };
    const rows = state.page?.items ?? [];
    return <div className="arc-page-scroll"><main className="arc-page arc-workspace arc-task-workspace">
        <header className="arc-heading"><h1>Tasks</h1></header>
        <div className="arc-work-toolbar"><TaskViewNavigation /></div>
        <section className="arc-queue-content">
        <div className="arc-toolbar">
            <h2>Queue</h2>
            <ArcProjectPicker source={projects} value={project} onChange={changeProject} filter all={project === null}
                onAll={() => changeProject(null)} onlyProjects disabled={busy} />
        </div>
        {error ? <p role="alert">{error}</p> : null}
        {state.error ? <p role="alert">{state.error instanceof Error ? state.error.message : "Queue is unavailable."}
            {" "}<button type="button" className="ghost-btn" onClick={() => controller.refreshNow()}>Retry</button></p> : null}
        {state.loading && !state.page ? <p role="status">Loading queue...</p> : null}
        {state.page && rows.length === 0 ? <div className="arc-empty">No queued tasks.</div> : null}
        <ol className="arc-queue-list" aria-label="Queued tasks">
            {rows.map((row, index) => <li key={row.id} className="arc-queue-row">
                <button type="button" className="arc-queue-task" onClick={() => onOpenTask(row.id)}>
                    <span>{row.title}</span> <span className="arc-meta">{row.shortId}</span>
                    {row.project ? <span className="badge" title={row.project}>{row.project}</span> : null}
                    <span className="arc-meta">{row.status.replaceAll("_", " ")}</span>
                </button>
                <div className="arc-queue-actions">
                    <button type="button" className="ghost-btn" aria-label={`Move ${row.title} up`}
                        disabled={busy || state.loading || (index === 0 && state.backCount === 0)} onClick={() => void changeQueue(row.id, "up")}>↑</button>
                    <button type="button" className="ghost-btn" aria-label={`Move ${row.title} down`}
                        disabled={busy || state.loading || (index === rows.length - 1 && !state.page?.nextCursor)} onClick={() => void changeQueue(row.id, "down")}>↓</button>
                    <button type="button" className="ghost-btn" aria-label={`Remove ${row.title} from queue`}
                        disabled={busy || state.loading} onClick={() => void changeQueue(row.id, "remove")}>Remove</button>
                </div>
            </li>)}
        </ol>
        {listPagination(controller, state, "Queue", true)}
        </section>
    </main></div>;
}
