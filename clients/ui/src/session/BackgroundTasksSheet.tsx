import { useCallback, useState } from "react";

import { ChevronRightIcon, TerminalIcon } from "../components/Icons.tsx";
import { OverlaySheet } from "../overlays/OverlaySheet.tsx";
import { showToast } from "../overlays/toasts.ts";
import type { BackgroundTaskRow } from "../protocol/backgroundTaskFacts.ts";
import { BackgroundTaskCard } from "./BackgroundTaskCard.tsx";
import { useBackgroundTaskList, type BackgroundTaskSend } from "./useBackgroundTasks.ts";

type SectionName = "running" | "finished";

export interface BackgroundTasksSheetProps {
    readonly send?: BackgroundTaskSend;
    // Commands that finished at or before this time stay hidden.
    readonly clearedAt: number;
    readonly onClear: () => void;
    readonly onClose: () => void;
}

export function BackgroundTasksSheet({ send, clearedAt, onClear, onClose }: BackgroundTasksSheetProps) {
    const [pages, setPages] = useState(1);
    const [version, setVersion] = useState(0);
    const refresh = useCallback(() => setVersion((value) => value + 1), []);
    const { list, error } = useBackgroundTaskList(send, pages, version);
    const [closed, setClosed] = useState<Readonly<Partial<Record<SectionName, true>>>>({});
    const [openTask, setOpenTask] = useState<string>();
    const rows = list?.rows ?? [];
    const running = rows.filter((task) => task.finishedAt === undefined)
        .sort((left, right) => left.startedAt - right.startedAt);
    const finished = rows.filter((task) => task.finishedAt !== undefined && task.finishedAt > clearedAt)
        .sort((left, right) => right.finishedAt! - left.finishedAt!);
    const hasMore = list?.hasMore ?? false;
    const hidden = Math.max(0, (list?.runningCount ?? 0) - running.length);
    const loading = hasMore && (list?.pages ?? 0) < pages;

    const section = (name: SectionName, title: string, count: string | undefined, tasks: readonly BackgroundTaskRow[], note: string | undefined) => {
        const open = closed[name] !== true;
        return (
            <section aria-label={title}>
                <button type="button" className="background-tasks-section" aria-expanded={open}
                    onClick={() => setClosed({ ...closed, [name]: open ? true : undefined })}>
                    <ChevronRightIcon className="background-task-chevron" />
                    <span>{title}</span>
                    {count === undefined ? null : <span className="background-tasks-count">{count}</span>}
                </button>
                {open ? (
                    <>
                        {tasks.length === 0 ? null : (
                            <ul className="background-task-list">
                                {tasks.map((task) => {
                                    const key = `${task.sessionId}:${task.processId}`;
                                    return (
                                        <BackgroundTaskCard key={key} task={task} send={send} open={openTask === key}
                                            onToggle={() => setOpenTask(openTask === key ? undefined : key)}
                                            onLeave={onClose} onStopped={refresh} />
                                    );
                                })}
                            </ul>
                        )}
                        {note === undefined || list === undefined ? null : <p className="background-tasks-empty">{note}</p>}
                    </>
                ) : null}
            </section>
        );
    };

    return (
        <OverlaySheet title="Background tasks" Icon={TerminalIcon} name="background-commands" onClose={onClose} className="background-tasks-sheet"
            head={finished.length === 0 ? null : (
                <button type="button" className="ghost-btn" onClick={() => {
                    onClear();
                    showToast("Cleared finished tasks");
                }}>Clear finished</button>
            )}>
            {error === undefined ? null : <p className="subagent-error" role="alert">{error}</p>}
            {(list?.unavailable ?? 0) > 0 ? <p className="subagent-error" role="status">Some commands are unavailable or not yet listed. The list and count may be incomplete.</p> : null}
            {list === undefined && error === undefined ? <p className="background-tasks-empty">Loading background tasks...</p> : null}
            {section("running", "Running", list === undefined || list.runningCount === 0 ? undefined : String(list.runningCount), running,
                hidden > 0 && hasMore ? `${hidden} more not loaded yet.` : running.length === 0 && hidden === 0 ? "Nothing is running." : undefined)}
            {section("finished", "Finished", finished.length === 0 ? undefined : `${finished.length}${hasMore ? "+" : ""}`, finished,
                finished.length > 0 ? undefined : hasMore ? "No finished tasks loaded yet." : "Nothing has finished yet.")}
            {hasMore ? (
                <button type="button" className="ghost-btn background-tasks-more" disabled={loading} onClick={() => setPages((list?.pages ?? 1) + 1)}>
                    {loading ? "Loading..." : "Load more"}
                </button>
            ) : null}
        </OverlaySheet>
    );
}
