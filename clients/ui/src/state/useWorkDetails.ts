import { useEffect, useState } from "react";

import type { WorkRowFacts } from "../protocol/client.ts";
import { HOST_POLL_MS } from "./frameBudget.ts";

export type WorkDetails = Readonly<Record<string, WorkRowFacts>>;
export type GetWorkRows = (ids: readonly string[], signal?: AbortSignal) => Promise<{ readonly sessions: WorkDetails }>;

const WORK_DETAILS_BATCH = 100;
const EMPTY: WorkDetails = {};

export async function fetchWorkDetails(
    ids: readonly string[],
    request: GetWorkRows,
    current: () => boolean = () => true,
    signal?: AbortSignal,
): Promise<WorkDetails> {
    const details: Record<string, WorkRowFacts> = Object.create(null);
    for (let index = 0; index < ids.length && current(); index += WORK_DETAILS_BATCH) {
        const batch = ids.slice(index, index + WORK_DETAILS_BATCH);
        const response = await request(batch, signal);
        if (!current()) break;
        for (const id of batch) {
            const row = response.sessions[id];
            if (row !== undefined) details[id] = row;
        }
    }
    return details;
}

function sameDetails(left: WorkDetails, right: WorkDetails): boolean {
    const ids = Object.keys(left);
    if (ids.length !== Object.keys(right).length) return false;
    return ids.every((id) => {
        const a = left[id];
        const b = right[id];
        return a !== undefined && b !== undefined
            && a.name === b.name
            && a.workspace === b.workspace
            && a.status === b.status
            && a.updated_at === b.updated_at
            && a.live === b.live
            && a.chat === b.chat
            && a.turn_started_at === b.turn_started_at
            && a.waiting_started_at === b.waiting_started_at
            && a.branch === b.branch
            && a.last_tool?.name === b.last_tool?.name
            && a.last_tool?.at === b.last_tool?.at
            && a.context?.used === b.context?.used
            && a.context?.window === b.context?.window;
    });
}

export function useWorkDetails(ids: readonly string[], attached: boolean, request: GetWorkRows): WorkDetails {
    const [details, setDetails] = useState<WorkDetails>(EMPTY);
    const idsKey = JSON.stringify(ids);
    useEffect(() => {
        if (!attached || idsKey === "[]") {
            setDetails((current) => sameDetails(current, EMPTY) ? current : EMPTY);
            return;
        }
        const requested = JSON.parse(idsKey) as string[];
        let active = true;
        let busy = false;
        const controller = new AbortController();
        const refresh = async (): Promise<void> => {
            if (busy || !active) return;
            busy = true;
            try {
                const next = await fetchWorkDetails(requested, request, () => active, controller.signal);
                if (active) setDetails((current) => sameDetails(current, next) ? current : next);
            } catch {
                if (active) setDetails((current) => sameDetails(current, EMPTY) ? current : EMPTY);
            } finally {
                busy = false;
            }
        };
        void refresh();
        const timer = window.setInterval(() => void refresh(), HOST_POLL_MS);
        return () => {
            active = false;
            controller.abort();
            window.clearInterval(timer);
        };
    }, [idsKey, attached, request]);
    return details;
}
