import { useEffect, useMemo, useRef, useState } from "react";

import type { BodyVersion } from "../../../../../../packages/arc/src/types.ts";
import type { ArcTaskPageSource } from "../types.ts";
import { useArcDesktop } from "../ArcDesktop.tsx";
import { ChevronRightIcon } from "../../../components/Icons.tsx";
import { relativeTime } from "../../../protocol/sessions.ts";
import { ListStatus } from "./ListStatus.tsx";
import { versionRowKey } from "./row-keys.ts";
import { createTaskPageRequests } from "./section-requests.ts";
import { taskErrorMessage } from "./task-actions.ts";
import { useTaskPageList } from "./use-task-page-list.ts";

export interface TaskHistoryProps {
    taskId: string;
    source: ArcTaskPageSource;
}

type VersionState = "idle" | "loading" | "ready" | "missing" | "failed";

export function TaskHistory({ taskId, source }: TaskHistoryProps) {
    const desktop = useArcDesktop();
    const [open, setOpen] = useState(false);
    const [selected, setSelected] = useState<number | null>(null);
    const [version, setVersion] = useState<BodyVersion | null>(null);
    const [status, setStatus] = useState<VersionState>("idle");
    const [error, setError] = useState<string | null>(null);
    const generation = useRef(0);
    const identity = useRef({ source, taskId });
    if (identity.current.source !== source || identity.current.taskId !== taskId) {
        identity.current = { source, taskId };
        generation.current++;
        setOpen(false);
        setSelected(null);
        setVersion(null);
        setStatus("idle");
        setError(null);
    }
    const requests = useMemo(() => createTaskPageRequests(source, taskId), [source, taskId]);
    const versions = useTaskPageList(requests.versions, open, versionRowKey);
    useEffect(() => () => {
        generation.current++;
    }, [source, taskId]);

    function toggle(isOpen: boolean) {
        if (!isOpen) {
            generation.current++;
            setSelected(null);
            setVersion(null);
            setStatus("idle");
            setError(null);
        }
        setOpen(isOpen);
    }

    async function selectVersion(number: number) {
        const request = ++generation.current;
        setSelected(number);
        setVersion(null);
        setStatus("loading");
        setError(null);
        try {
            const result = await source.getBodyVersion(taskId, number);
            if (request !== generation.current) return;
            setVersion(result);
            setStatus(result === null ? "missing" : "ready");
        } catch (cause) {
            if (request !== generation.current) return;
            setError(taskErrorMessage(cause));
            setStatus("failed");
        }
    }

    return (
        <details className={desktop ? "arc-group" : undefined} open={open} onToggle={(event) => toggle(event.currentTarget.open)}>
            <summary className={desktop ? "arc-group-summary" : undefined}>{desktop ? <ChevronRightIcon className="arc-group-chevron" /> : null}History</summary>
            {open ? (
                <div>
                    {versions.state.items.length ? (
                        <ul className="arc-detail-list">
                            {versions.state.items.map((item) => (
                                <li key={item.version}>
                                    <button
                                        type="button"
                                        className="ghost-btn"
                                        aria-pressed={selected === item.version}
                                        onClick={() => void selectVersion(item.version)}
                                    >
                                        <span>Version {item.version}{" · "}
                                            <time dateTime={item.createdAt} title={desktop ? new Date(item.createdAt).toLocaleString() : undefined}>{desktop ? relativeTime(Date.parse(item.createdAt), Date.now()) : item.createdAt}</time>
                                            {item.author ? ` · ${item.author.kind}` : ""}
                                            {item.author?.sessionId ? `: ${item.author.sessionId}` : ""}</span>
                                    </button>
                                </li>
                            ))}
                        </ul>
                    ) : null}
                    <ListStatus label="History" countLabels={{ singular: "body version", plural: "body versions" }} empty="No body history." {...versions} />
                    {status === "loading" ? <p role="status">Loading version {selected}...</p> : null}
                    {status === "missing" ? <p role="status">Version {selected} is no longer available.</p> : null}
                    {status === "failed" ? (
                        <div role="alert">
                            <p>Could not load version {selected}: {error}</p>
                            <button
                                type="button"
                                className="ghost-btn"
                                onClick={() => {
                                    if (selected !== null) void selectVersion(selected);
                                }}
                            >
                                Retry version
                            </button>
                        </div>
                    ) : null}
                    {status === "ready" && version ? (
                        <div>
                            <h3>Version {version.version}</h3>
                            <pre style={{ whiteSpace: "pre-wrap", overflowWrap: "anywhere" }}>{version.body}</pre>
                        </div>
                    ) : null}
                </div>
            ) : null}
        </details>
    );
}
