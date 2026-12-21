import { useEffect, useState } from "react";

import { useArcDesktop } from "../ArcDesktop.tsx";
import { ArcSourceError, type ArcSource } from "../arc-source.ts";
import { notifyQueueChanged, QUEUE_CHANGED, type QueueChange } from "../queue-events.ts";
import { useArcSources } from "../sources.tsx";

export function QueueTaskAction({ taskId }: { taskId: string }) {
    const desktop = useArcDesktop();
    const source = useArcSources().arc;
    if (!desktop || !source) return null;
    return <QueueAction source={source} taskId={taskId} />;
}

function QueueAction({ source, taskId }: { source: ArcSource; taskId: string }) {
    const [queued, setQueued] = useState<boolean>();
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState("");
    const [refresh, setRefresh] = useState(0);
    useEffect(() => {
        let current = true;
        setQueued(undefined);
        void source.isQueued(taskId).then((value) => {
            if (current) setQueued(value);
        }, (cause: unknown) => {
            if (current) setError(cause instanceof Error ? cause.message : "Could not load queue membership.");
        });
        return () => { current = false; };
    }, [source, taskId, refresh]);
    useEffect(() => {
        const changed = (event: Event) => {
            const detail = (event as CustomEvent<QueueChange>).detail;
            if (detail?.membershipTaskId === taskId) setRefresh(value => value + 1);
        };
        document.addEventListener(QUEUE_CHANGED, changed);
        return () => document.removeEventListener(QUEUE_CHANGED, changed);
    }, [taskId]);
    const change = async () => {
        if (queued === undefined) { setError(""); setRefresh(value => value + 1); return; }
        setBusy(true);
        setError("");
        try {
            if (queued) await source.dequeueTask(taskId);
            else await source.enqueueTask(taskId);
            setQueued(!queued);
            notifyQueueChanged(taskId);
        } catch (cause) {
            if (cause instanceof ArcSourceError && cause.outcomeUnknown) {
                setQueued(undefined);
                notifyQueueChanged(taskId);
            }
            setError(cause instanceof Error ? cause.message : "Could not update the queue.");
        } finally {
            setBusy(false);
        }
    };
    return <>
        <button type="button" className="ghost-btn" data-loading={queued === undefined && !error ? "" : undefined} disabled={busy || (queued === undefined && !error)} onClick={() => void change()}>
            {queued === undefined ? error ? "Retry queue" : "Loading queue..." : queued ? "Remove from queue" : "Add to queue"}
        </button>
        {error ? <span role="alert">{error}</span> : null}
    </>;
}
