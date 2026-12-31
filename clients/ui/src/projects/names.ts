import { useEffect, useMemo, useState } from "react";

import type { WorkRowFacts } from "../protocol/client.ts";
import type { SessionRow } from "../protocol/sessions.ts";
import { fetchWorkDetails, type GetWorkRows, type WorkDetails } from "../state/useWorkDetails.ts";
import type { ProjectView } from "./selection.ts";
import { projectThreads, sessionRowFromWorkRow, threadTitleLookup } from "./threadRows.ts";

const NO_DETAILS: WorkDetails = {};

export interface OpenThreadInfoInput {
    readonly view: ProjectView | undefined;
    readonly coordinatorId: string;
    readonly rows: readonly SessionRow[] | undefined;
    readonly attached: boolean;
    readonly request: GetWorkRows;
}

export interface OpenThreadInfo {
    readonly title: (threadId: string) => string | undefined;
    readonly row: (threadId: string) => SessionRow | undefined;
}

// Rows for the open coordinator's threads. The loaded rows cover most of them; the rest are read
// once per project so a chip can show a title and state from a page the sidebar has not loaded.
export function useOpenThreadInfo(input: OpenThreadInfoInput): OpenThreadInfo {
    const { view, coordinatorId, rows, attached, request } = input;
    const missing = useMemo(() => {
        if (view === undefined || view.coordinatorId !== coordinatorId) return [];
        const name = new Map((rows ?? []).map((row) => [row.id, row.name] as const));
        return projectThreads(view.project)
            .map((thread) => thread.id)
            .filter((id) => {
                const loaded = name.get(id);
                return loaded === undefined || loaded === "";
            });
    }, [view, coordinatorId, rows]);
    const idsKey = JSON.stringify(missing);
    const [details, setDetails] = useState<WorkDetails>(NO_DETAILS);
    useEffect(() => {
        if (!attached || idsKey === "[]") {
            setDetails((current) => Object.keys(current).length === 0 ? current : NO_DETAILS);
            return;
        }
        const requested = JSON.parse(idsKey) as string[];
        let active = true;
        const controller = new AbortController();
        void (async () => {
            try {
                const next = await fetchWorkDetails(requested, request, () => active, controller.signal);
                if (active) setDetails(next);
            } catch {
                if (active) setDetails(NO_DETAILS);
            }
        })();
        return () => {
            active = false;
            controller.abort();
        };
    }, [idsKey, attached, request]);
    const title = useMemo(() => threadTitleLookup(rows ?? [], details), [rows, details]);
    const row = useMemo(() => {
        const map = new Map((rows ?? []).map((entry) => [entry.id, entry] as const));
        for (const [id, facts] of Object.entries(details)) {
            if (map.has(id)) continue;
            map.set(id, sessionRowFromWorkRow(id, facts));
        }
        return (threadId: string) => map.get(threadId);
    }, [rows, details]);
    return useMemo(() => ({ title, row }), [title, row]);
}
