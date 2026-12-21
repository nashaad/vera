import { useMemo, useRef, useState } from "react";

import type { HealthMark, ProposedPriority } from "../../../../../../packages/arc/src/health/report-types.ts";
import type { ArcHomeSection } from "../../../protocol/arcHomeSettings.ts";
import type { DesktopBridge } from "../../../protocol/bridge.ts";
import { ArcSourceError, createArcSourceRequest } from "../arc-source-operations.ts";

// Where a write's result shows: the section or list whose button was pressed.
export type HomeWritePlace = ArcHomeSection | "hidden";

export interface HomeWriteFailure {
    readonly place: HomeWritePlace;
    readonly message: string;
}

export interface HomeWriteStatus {
    readonly place: HomeWritePlace;
    readonly text: string;
}

export interface HomeWrites {
    readonly busy: boolean;
    readonly error: HomeWriteFailure | null;
    readonly status: HomeWriteStatus | null;
    setMark(place: HomeWritePlace, kind: HealthMark["kind"], keys: readonly string[], until: string | null): Promise<boolean>;
    clearMark(place: HomeWritePlace, kind: HealthMark["kind"], keys: readonly string[]): Promise<boolean>;
    ratePriorities(place: HomeWritePlace, proposals: readonly Pick<ProposedPriority, "taskId" | "priority">[]): Promise<boolean>;
}

// Sends one request per key in order. The first failure stops the rest.
async function eachKey(keys: readonly string[], send: (key: string) => Promise<unknown>): Promise<void> {
    for (const key of keys) {
        await send(key);
    }
}

interface RateCount {
    rated: number;
    changed: number;
}

function ratedText({ rated, changed }: RateCount): string {
    const tasks = rated === 1 ? "task" : "tasks";
    if (changed === 0) return `Rated ${rated} ${tasks}.`;
    const left = changed === 1 ? "1 had changed and was left alone." : `${changed} had changed and were left alone.`;
    return `Rated ${rated} ${tasks}. ${left}`;
}

function failureMessage(cause: unknown): string {
    return cause instanceof Error ? cause.message : "The change was not saved.";
}

// Home writes one at a time. Every write refreshes the page, also when it failed.
export function useHomeWrites(bridge: Pick<DesktopBridge, "arc">, refresh: () => void): HomeWrites {
    const request = useMemo(() => createArcSourceRequest(bridge), [bridge]);
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState<HomeWriteFailure | null>(null);
    const [status, setStatus] = useState<HomeWriteStatus | null>(null);
    const running = useRef(false);

    async function rate(place: HomeWritePlace, proposals: readonly Pick<ProposedPriority, "taskId" | "priority">[]) {
        const count: RateCount = { rated: 0, changed: 0 };
        try {
            for (const proposal of proposals) {
                await rateOne(proposal, count);
            }
        } finally {
            if (count.rated + count.changed > 0) setStatus({ place, text: ratedText(count) });
        }
    }

    async function rateOne(proposal: Pick<ProposedPriority, "taskId" | "priority">, count: RateCount) {
        try {
            await request("update_task", {
                ref: proposal.taskId,
                patch: { priority: proposal.priority },
                options: { expectedPriority: 0 },
            }, { write: true });
            count.rated += 1;
        } catch (cause) {
            if (cause instanceof ArcSourceError && cause.code === "conflict") {
                count.changed += 1;
                return;
            }
            throw cause;
        }
    }

    async function write(place: HomeWritePlace, action: () => Promise<void>): Promise<boolean> {
        if (running.current) return false;
        running.current = true;
        setBusy(true);
        setError(null);
        setStatus(null);
        try {
            await action();
            return true;
        } catch (cause) {
            setError({ place, message: failureMessage(cause) });
            return false;
        } finally {
            running.current = false;
            setBusy(false);
            refresh();
        }
    }

    return {
        busy,
        error,
        status,
        setMark: (place, kind, keys, until) => write(place, () => eachKey(keys, (key) =>
            request("set_health_mark", { input: { kind, key, until } }, { write: true }))),
        clearMark: (place, kind, keys) => write(place, () => eachKey(keys, (key) =>
            request("clear_health_mark", { kind, key }, { write: true }))),
        ratePriorities: (place, proposals) => write(place, () => rate(place, proposals)),
    };
}
