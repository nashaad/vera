import { useState } from "react";

import { arcDataMessage } from "../data-state.ts";
import { TaskBodyEditor } from "../TaskBodyEditor.tsx";
import type { TaskBodyEditorProps } from "../TaskBodyEditor.tsx";
import type { ArcTaskPageData } from "../types.ts";

interface LegacyTaskPageProps {
    data: ArcTaskPageData;
    onSaveBody?: TaskBodyEditorProps["onSave"];
    onDirtyChange?: (dirty: boolean) => void;
    onOpenTask?: (id: string) => void;
    onOpenSession?: (id: string) => void;
}

export function LegacyTaskPage({ data, onSaveBody, onDirtyChange, onOpenTask, onOpenSession }: LegacyTaskPageProps) {
    const [tab, setTab] = useState<"task" | "activity">("task");
    const task = data.task;
    return (
        <div className="arc-page-scroll">
            <main className="arc-page">
                <div className="arc-breadcrumb">Tasks / {task.shortId}</div>
                <div className="arc-tabs" role="tablist" aria-label="Task views">
                    <button type="button" role="tab" aria-selected={tab === "task"} onClick={() => setTab("task")}>Task</button>
                    <button type="button" role="tab" aria-selected={tab === "activity"} onClick={() => setTab("activity")}>Activity</button>
                </div>
                <section className="arc-detail" role="tabpanel" aria-label="Activity" hidden={tab !== "activity"}>
                    {data.activity.state !== "ready" ? (
                        <p className="arc-meta" role={data.activity.state === "failed" ? "alert" : "status"}>
                            {arcDataMessage(data.activity, "Activity")}
                        </p>
                    ) : data.activity.value.length ? (
                        <ul>{data.activity.value.map((entry, index) => <li key={`${index}:${entry}`}>{entry}</li>)}</ul>
                    ) : <p className="arc-meta">No activity to show.</p>}
                </section>
                <section className="arc-detail" role="tabpanel" aria-label="Task" hidden={tab !== "task"}>
                    <h1>{task.title}</h1>
                    <div className="arc-chips">
                        <span className="badge">{task.status}</span>
                        {task.priority !== undefined && task.priority > 0 ? <span className="badge">P{task.priority}</span> : null}
                        {task.project ? <span className="badge">{task.project}</span> : null}
                        <span className="badge">{task.place}</span>
                    </div>
                    <TaskBodyEditor
                        taskId={task.id}
                        body={data.body}
                        bodyVersion={data.bodyVersion}
                        onSave={onSaveBody}
                        onDirtyChange={onDirtyChange}
                    />
                    <h2>Depends on</h2>
                    {data.dependencies.state !== "ready" ? (
                        <p className="arc-meta" role={data.dependencies.state === "failed" ? "alert" : "status"}>
                            {arcDataMessage(data.dependencies, "Dependencies")}
                        </p>
                    ) : data.dependencies.value.length ? (
                        <ul className="arc-detail-list">
                            {data.dependencies.value.map((dependency) => (
                                <li key={dependency.id}>
                                    <button
                                        type="button"
                                        disabled={onOpenTask === undefined}
                                        title={onOpenTask === undefined ? "Opening tasks is not available." : undefined}
                                        onClick={() => onOpenTask?.(dependency.id)}
                                    >
                                        <span className="arc-status" title={dependency.status} />
                                        <span className="arc-meta">{dependency.shortId}</span>
                                        {dependency.title}
                                    </button>
                                </li>
                            ))}
                        </ul>
                    ) : <p className="arc-meta">No dependencies.</p>}
                    <h2>Sessions</h2>
                    {task.sessions.state !== "ready" ? (
                        <p className="arc-meta" role={task.sessions.state === "failed" ? "alert" : "status"}>
                            {arcDataMessage(task.sessions, "Sessions")}
                        </p>
                    ) : task.sessions.value.length ? (
                        <ul className="arc-detail-list">
                            {task.sessions.value.map((session) => (
                                <li key={session.id}>
                                    <button
                                        type="button"
                                        disabled={onOpenSession === undefined}
                                        title={onOpenSession === undefined ? "Opening sessions is not available." : undefined}
                                        onClick={() => onOpenSession?.(session.id)}
                                    >
                                        {session.title}
                                    </button>
                                </li>
                            ))}
                        </ul>
                    ) : <p className="arc-meta">No sessions.</p>}
                </section>
            </main>
        </div>
    );
}
