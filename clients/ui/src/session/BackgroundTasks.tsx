import { useCallback, useEffect, useState } from "react";
import { createPortal } from "react-dom";

import { ClockIcon } from "../components/Icons.tsx";
import { OverlaySheet } from "../overlays/OverlaySheet.tsx";
import { showToast } from "../overlays/toasts.ts";
import { useRouter } from "../pages/router.tsx";
import { sessionPlace } from "../pages/routes.ts";
import type { BackgroundTaskCursor, BackgroundTaskOutput, BackgroundTaskPage, BackgroundTaskRequest, BackgroundTaskResponse, BackgroundTaskRow } from "../protocol/backgroundTaskFacts.ts";
import { useViewEnvironment } from "../views/env.tsx";
import "./BackgroundTasks.css";

type Request = (request: BackgroundTaskRequest) => Promise<BackgroundTaskResponse>;

function pageOf(response: BackgroundTaskResponse): BackgroundTaskPage {
    if (response.error !== undefined) throw new Error(response.error);
    if (response.result === null || response.result === undefined || !("commands" in response.result)) throw new Error("The host did not return a task list.");
    return response.result;
}

export function BackgroundTasks() {
    const { connection, backgroundCommands } = useViewEnvironment();
    const [count, setCount] = useState<number | undefined>();
    const [unavailable, setUnavailable] = useState(true);
    const [open, setOpen] = useState(false);
    const [clearedAt, setClearedAt] = useState(0);
    useEffect(() => {
        if (connection.phase !== "attached" || backgroundCommands === undefined) {
            setCount(undefined);
            setUnavailable(true);
            return;
        }
        let live = true;
        let timer: ReturnType<typeof setTimeout> | undefined;
        const poll = async (): Promise<void> => {
            try {
                const page = pageOf(await backgroundCommands({ action: "list", limit: 0 }));
                if (live) { setCount(page.runningCount); setUnavailable(page.unavailable > 0); }
            } catch {
                if (live) { setCount(undefined); setUnavailable(true); }
            } finally {
                if (live) timer = setTimeout(() => void poll(), 3_000);
            }
        };
        void poll();
        return () => { live = false; if (timer !== undefined) clearTimeout(timer); };
    }, [backgroundCommands, connection.phase]);
    return (
        <>
            <button type="button" className="tasks-pill background-tasks-pill" onClick={() => setOpen(true)}
                title="Background commands" aria-label={unavailable ? "Background commands, count unavailable" : `${count ?? 0} background commands running`}>
                <ClockIcon className="tasks-pill-icon" />
                <span>Tasks</span>
                <span className="tasks-pill-count">{unavailable ? "?" : count ?? 0}</span>
            </button>
            {open && createPortal(
                <BackgroundTasksSheet request={backgroundCommands} clearedAt={clearedAt} onClear={() => setClearedAt(Date.now())} onClose={() => setOpen(false)} />,
                document.body,
            )}
        </>
    );
}

interface BackgroundTasksSheetProps {
    readonly request?: Request;
    readonly clearedAt: number;
    readonly onClear: () => void;
    readonly onClose: () => void;
}

function BackgroundTasksSheet({ request, clearedAt, onClear, onClose }: BackgroundTasksSheetProps) {
    const [page, setPage] = useState<BackgroundTaskPage>();
    const [error, setError] = useState<string>();
    const [after, setAfter] = useState<BackgroundTaskCursor>();
    const [previous, setPrevious] = useState<readonly (BackgroundTaskCursor | undefined)[]>([]);
    const [expanded, setExpanded] = useState<string>();
    const [version, setVersion] = useState(0);
    const refresh = useCallback(() => setVersion((value) => value + 1), []);
    useEffect(() => {
        let live = true;
        let timer: ReturnType<typeof setTimeout> | undefined;
        const poll = async (): Promise<void> => {
            try {
                if (request === undefined) throw new Error("Background commands are unavailable.");
                const next = pageOf(await request({ action: "list", limit: 50, ...(after === undefined ? {} : { after }) }));
                if (live) { setPage(next); setError(undefined); }
            } catch (caught) {
                if (live) setError(caught instanceof Error ? caught.message : "Background commands are unavailable.");
            } finally {
                if (live) timer = setTimeout(() => void poll(), 2_000);
            }
        };
        void poll();
        return () => { live = false; if (timer !== undefined) clearTimeout(timer); };
    }, [request, after, version]);
    const visible = (page?.commands ?? []).filter((task) => task.finishedAt === undefined || task.finishedAt > clearedAt);
    const running = visible.filter((task) => task.finishedAt === undefined);
    const finished = visible.filter((task) => task.finishedAt !== undefined);
    return (
        <OverlaySheet title="Background tasks" Icon={ClockIcon} name="background-commands" onClose={onClose} className="background-tasks-sheet"
            head={<button type="button" className="subagent-action" onClick={onClear}>Clear finished</button>}>
            {error === undefined ? null : <p className="subagent-error" role="alert">{error}</p>}
            {(page?.unavailable ?? 0) > 0 ? <p className="subagent-error" role="status">Some commands are unavailable or not yet listed. The list and count may be incomplete.</p> : null}
            {page === undefined && error === undefined ? <p className="view-empty">Loading background commands...</p> : null}
            <TaskGroup title="Running" tasks={running} request={request} expanded={expanded} setExpanded={setExpanded} onClose={onClose} refresh={refresh} />
            <TaskGroup title="Finished" tasks={finished} request={request} expanded={expanded} setExpanded={setExpanded} onClose={onClose} refresh={refresh} />
            {page === undefined ? null : (
                <div className="background-tasks-pages">
                    <button type="button" className="subagent-action" disabled={previous.length === 0} onClick={() => {
                        setPage(undefined); setAfter(previous.at(-1)); setPrevious(previous.slice(0, -1)); setExpanded(undefined);
                    }}>Previous</button>
                    <button type="button" className="subagent-action" disabled={!page.hasMore || page.nextCursor === undefined} onClick={() => {
                        if (page.nextCursor === undefined) return;
                        setPage(undefined); setPrevious([...previous.slice(-19), after]); setAfter(page.nextCursor); setExpanded(undefined);
                    }}>Next</button>
                </div>
            )}
        </OverlaySheet>
    );
}

interface TaskGroupProps {
    readonly title: string;
    readonly tasks: readonly BackgroundTaskRow[];
    readonly request?: Request;
    readonly expanded?: string;
    readonly setExpanded: (key: string | undefined) => void;
    readonly onClose: () => void;
    readonly refresh: () => void;
}

function TaskGroup({ title, tasks, request, expanded, setExpanded, onClose, refresh }: TaskGroupProps) {
    return <section className="background-task-group">
        <h3 className="tasks-heading">{title} {tasks.length}</h3>
        {tasks.length === 0 ? <p className="view-empty">No {title.toLowerCase()} commands on this page.</p> : <ul className="background-task-list">
            {tasks.map((task) => {
                const key = `${task.sessionId}:${task.processId}`;
                return <Task key={key} task={task} request={request} expanded={expanded === key} onExpand={() => setExpanded(expanded === key ? undefined : key)} onClose={onClose} refresh={refresh} />;
            })}
        </ul>}
    </section>;
}

interface TaskProps {
    readonly task: BackgroundTaskRow;
    readonly request?: Request;
    readonly expanded: boolean;
    readonly onExpand: () => void;
    readonly onClose: () => void;
    readonly refresh: () => void;
}

function Task({ task, request, expanded, onExpand, onClose, refresh }: TaskProps) {
    const { navigate } = useRouter();
    const { connection } = useViewEnvironment();
    const [output, setOutput] = useState<BackgroundTaskOutput>();
    const [error, setError] = useState<string>();
    const [stopping, setStopping] = useState(false);
    const [stopError, setStopError] = useState<string>();
    useEffect(() => {
        if (!expanded || request === undefined) { setOutput(undefined); return; }
        let live = true;
        let timer: ReturnType<typeof setTimeout> | undefined;
        const poll = async (): Promise<void> => {
            try {
                const response = await request({ action: "read", sessionId: task.sessionId, processId: task.processId });
                if (response.error !== undefined) throw new Error(response.error);
                if (response.result === null || response.result === undefined || !("output" in response.result)) throw new Error("This command is no longer available.");
                if (live) { setOutput(response.result); setError(undefined); }
            } catch (caught) {
                if (live) setError(caught instanceof Error ? caught.message : "Output is unavailable.");
            } finally {
                if (live) timer = setTimeout(() => void poll(), 2_000);
            }
        };
        void poll();
        return () => { live = false; if (timer !== undefined) clearTimeout(timer); };
    }, [expanded, request, task.sessionId, task.processId]);
    const stop = async (): Promise<void> => {
        if (request === undefined || stopping) return;
        setStopping(true);
        try {
            const response = await request({ action: "stop", sessionId: task.sessionId, processId: task.processId });
            if (response.error !== undefined) throw new Error(response.error);
            if (response.result === null || response.result === undefined || !("status" in response.result)) throw new Error("This command is no longer available.");
            if (response.result.status !== "exited" || response.result.terminationError !== undefined) throw new Error(response.result.terminationError ?? "The command stop could not be confirmed.");
            setStopError(undefined);
        } catch (caught) {
            setStopError(caught instanceof Error ? caught.message : "The command stop could not be confirmed.");
        } finally { setStopping(false); refresh(); }
    };
    const session = connection.sessionRows?.find((row) => row.id === task.sessionId);
    const name = session?.name ?? task.sessionName ?? task.sessionId.slice(0, 8);
    const status = task.finishedAt === undefined ? "Running" : task.exitObservationFailed === true ? "Exit unknown" : task.exitCode === 0 ? "Completed" : task.exitCode === undefined ? "Finished" : `Exit ${task.exitCode}`;
    const seconds = Math.max(0, Math.floor(((task.finishedAt ?? Date.now()) - task.startedAt) / 1_000));
    const duration = seconds < 60 ? `${seconds}s` : `${Math.floor(seconds / 60)}m ${seconds % 60}s`;
    return <li className="background-task">
        <button type="button" className="background-task-toggle" onClick={onExpand} aria-expanded={expanded}>
            <span className="background-task-chevron" aria-hidden="true">{expanded ? "▾" : "▸"}</span>
            <code title={task.command}>{task.command}</code>
            <span className="background-task-status" data-running={task.finishedAt === undefined}>{status}</span>
        </button>
        <div className="background-task-meta"><span>{name}</span><span>PID {task.pid}</span><span>{duration}</span></div>
        <div className="background-task-actions">
            <button type="button" className="subagent-action" onClick={() => {
                navigate({ kind: "session", agentId: task.sessionId, title: name, ...sessionPlace(session?.workspace ?? task.workspace, session?.chat ?? task.chat ?? false) }); onClose();
            }}>Open session</button>
            {task.finishedAt === undefined ? <button type="button" className="subagent-action" disabled={stopping} onClick={() => void stop()}>{stopping ? "Stopping..." : "Stop"}</button> : null}
        </div>
        {error === undefined ? null : <p className="subagent-error" role="alert">{error}</p>}
        {stopError === undefined ? null : <p className="subagent-error" role="alert">{stopError}</p>}
        {expanded ? <>
            <pre className="background-task-output">{output?.output || (output !== undefined ? "No output yet." : error === undefined ? "Loading output..." : "Output unavailable.")}</pre>
            <div className="background-task-actions">
                <button type="button" className="subagent-action" disabled={output === undefined} onClick={() => {
                    if (output === undefined) return;
                    void (async () => {
                        try {
                            await navigator.clipboard.writeText(output.output);
                            showToast("Output copied", "success");
                        } catch {
                            showToast("Could not copy the output", "danger");
                        }
                    })();
                }}>Copy output</button>
            </div>
        </> : null}
    </li>;
}
