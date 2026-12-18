import { useEffect, useLayoutEffect, useRef, useState } from "react";

import { ChevronRightIcon, CopyIcon, SquareIcon, TerminalIcon } from "../components/Icons.tsx";
import { showToast } from "../overlays/toasts.ts";
import { useRouter } from "../pages/router.tsx";
import { sessionPlace } from "../pages/routes.ts";
import type { BackgroundTaskOutput, BackgroundTaskRow } from "../protocol/backgroundTaskFacts.ts";
import { folderName } from "../protocol/sessionGroups.ts";
import { useViewEnvironment } from "../views/env.tsx";
import { backgroundTaskKind } from "./backgroundTaskKind.ts";
import { elapsedText } from "./LiveStatus.tsx";
import { useNow, type BackgroundTaskSend } from "./useBackgroundTasks.ts";
import { shortSessionId } from "../../../../src/session-id.ts";

type TaskState = "running" | "completed" | "stopped" | "failed" | "unknown" | "finished";

const STATE_WORDS: Readonly<Record<TaskState, string>> = {
    running: "Running",
    completed: "Completed",
    stopped: "Stopped",
    failed: "Failed",
    unknown: "Exit unknown",
    finished: "Finished",
};

function taskState(task: BackgroundTaskRow): TaskState {
    if (task.finishedAt === undefined) return "running";
    // A stopped command also reports a nonzero exit, so this comes first.
    if (task.stopped === true) return "stopped";
    if (task.exitObservationFailed === true) return "unknown";
    if (task.exitCode === undefined) return "finished";
    return task.exitCode === 0 ? "completed" : "failed";
}

export interface BackgroundTaskCardProps {
    readonly task: BackgroundTaskRow;
    readonly send?: BackgroundTaskSend;
    readonly open: boolean;
    readonly onToggle: () => void;
    readonly onLeave: () => void;
    readonly onStopped: () => void;
}

export function BackgroundTaskCard({ task, send, open, onToggle, onLeave, onStopped }: BackgroundTaskCardProps) {
    const state = taskState(task);
    const live = state === "running";
    const now = useNow(live);
    const { output, outputError } = useTaskOutput(task, send, open);
    const { stopping, stopError, stop } = useTaskStop(task, send, onStopped);
    const duration = elapsedText((task.finishedAt ?? now) - task.startedAt);
    return (
        <li className="background-task" data-state={state} data-open={open}>
            <div className="background-task-row">
                <button type="button" className="background-task-toggle" onClick={onToggle} aria-expanded={open}>
                    <span className="background-task-glyph" aria-hidden="true">
                        {live ? <span className="session-spinner" /> : <TerminalIcon />}
                    </span>
                    <span className="background-task-body">
                        <code className="background-task-command" title={task.command}>{task.command}</code>
                        <span className="background-task-meta">
                            <span>{backgroundTaskKind(task.command)}</span>
                            {live ? <span className="background-task-clock">{duration}</span> : (
                                <>
                                    <span className="background-task-state">{STATE_WORDS[state]}</span>
                                    <span>{duration}</span>
                                    {state === "failed" ? <span>exit {task.exitCode}</span> : null}
                                </>
                            )}
                        </span>
                    </span>
                    {live ? null : <ChevronRightIcon className="background-task-chevron" />}
                </button>
                {live ? (
                    <button type="button" className="background-task-stop" disabled={stopping} onClick={() => void stop()}
                        title="Stop this task" aria-label="Stop this task">
                        <SquareIcon />
                    </button>
                ) : null}
            </div>
            {task.terminationError === undefined ? null : <p className="subagent-error" role="alert">{task.terminationError}</p>}
            {stopError === undefined || stopError === task.terminationError ? null : <p className="subagent-error" role="alert">{stopError}</p>}
            {open ? <TaskDetail task={task} output={output} error={outputError} onLeave={onLeave} /> : null}
        </li>
    );
}

interface TaskDetailProps {
    readonly task: BackgroundTaskRow;
    readonly output?: BackgroundTaskOutput;
    readonly error?: string;
    readonly onLeave: () => void;
}

function TaskDetail({ task, output, error, onLeave }: TaskDetailProps) {
    const { connection } = useViewEnvironment();
    const { navigate } = useRouter();
    const log = useRef<HTMLPreElement>(null);
    // Follows new output until the reader scrolls up.
    const following = useRef(true);
    const text = output?.output;
    useLayoutEffect(() => {
        const element = log.current;
        if (element !== null && following.current && task.finishedAt === undefined) element.scrollTop = element.scrollHeight;
    }, [text, task.finishedAt]);
    const session = connection.sessionRows?.find((row) => row.id === task.sessionId);
    const name = session?.name ?? task.sessionName ?? shortSessionId(task.sessionId);
    const chat = session?.chat ?? task.chat ?? false;
    const workspace = session?.workspace ?? task.workspace;
    const copy = async (): Promise<void> => {
        if (output === undefined) return;
        try {
            await navigator.clipboard.writeText(output.output);
            showToast("Output copied", "success");
        } catch {
            showToast("Could not copy the output", "danger");
        }
    };
    return (
        <>
            {error === undefined ? null : <p className="subagent-error" role="alert">{error}</p>}
            <pre className="background-task-output" ref={log} onScroll={(event) => {
                const element = event.currentTarget;
                following.current = element.scrollHeight - element.scrollTop - element.clientHeight < 8;
            }}>{text || (output !== undefined ? "No output yet." : error === undefined ? "Loading output..." : "Output unavailable.")}</pre>
            <div className="background-task-actions">
                <button type="button" className="ghost-btn" disabled={output === undefined} onClick={() => void copy()}>
                    <CopyIcon className="background-task-action-icon" /> Copy output
                </button>
                <button type="button" className="ghost-btn" title={name} onClick={() => {
                    navigate({ kind: "session", agentId: task.sessionId, title: name, ...sessionPlace(workspace, chat) });
                    onLeave();
                }}>Open its session</button>
                <span className="background-task-workspace" title={chat ? undefined : workspace}>{chat ? "Chat" : folderName(workspace)}</span>
            </div>
        </>
    );
}

// Reads the output while the card is open and drops it when the card closes.
function useTaskOutput(task: BackgroundTaskRow, send: BackgroundTaskSend | undefined, open: boolean) {
    const [output, setOutput] = useState<BackgroundTaskOutput>();
    const [outputError, setOutputError] = useState<string>();
    const { sessionId, processId } = task;
    useEffect(() => {
        if (!open || send === undefined) {
            setOutput(undefined);
            setOutputError(undefined);
            return;
        }
        let live = true;
        let timer: ReturnType<typeof setTimeout> | undefined;
        const read = async (): Promise<void> => {
            try {
                const response = await send({ action: "read", sessionId, processId });
                if (response.error !== undefined) throw new Error(response.error);
                if (response.result === null || response.result === undefined || !("output" in response.result)) {
                    throw new Error("This command is no longer available.");
                }
                if (live) {
                    setOutput(response.result);
                    setOutputError(undefined);
                }
            } catch (caught) {
                if (live) setOutputError(caught instanceof Error ? caught.message : "Output is unavailable.");
            } finally {
                if (live) timer = setTimeout(() => void read(), 2_000);
            }
        };
        void read();
        return () => {
            live = false;
            if (timer !== undefined) clearTimeout(timer);
        };
    }, [open, send, sessionId, processId]);
    return { output, outputError };
}

function useTaskStop(task: BackgroundTaskRow, send: BackgroundTaskSend | undefined, onStopped: () => void) {
    const [stopping, setStopping] = useState(false);
    const [stopError, setStopError] = useState<string>();
    const stop = async (): Promise<void> => {
        if (send === undefined || stopping) return;
        setStopping(true);
        try {
            const response = await send({ action: "stop", sessionId: task.sessionId, processId: task.processId });
            if (response.error !== undefined) throw new Error(response.error);
            if (response.result === null || response.result === undefined || !("status" in response.result)) {
                throw new Error("This command is no longer available.");
            }
            if (response.result.status !== "exited" || response.result.terminationError !== undefined) {
                throw new Error(response.result.terminationError ?? "The command stop could not be confirmed.");
            }
            setStopError(undefined);
            showToast(`Stopped ${task.command.trim().split(/\s+/).slice(0, 3).join(" ").slice(0, 60)}`, "success");
        } catch (caught) {
            setStopError(caught instanceof Error ? caught.message : "The command stop could not be confirmed.");
        } finally {
            setStopping(false);
            onStopped();
        }
    };
    return { stopping, stopError, stop };
}
