import { useCallback, useEffect, useRef, useState } from "react";

import type { ContextPageCursor, ContextPagePart } from "../../../../src/core-extensions/context/context-data.ts";
import type { ContextReportResult } from "../protocol/context-report.ts";
import type { ContextState } from "./model.ts";
import type { ActiveSession } from "./activeSession.ts";

type Summary = Extract<ContextReportResult, { readonly ok: true; readonly part: "summary" }>;
type Page = Extract<ContextReportResult, { readonly ok: true; readonly items: readonly unknown[] }>;

type ReportStatus = "loading" | "ready" | "unsupported" | "unavailable";

// A streaming turn updates the context many times a second; one host read per interval is enough.
export const CONTEXT_REPORT_REFRESH_MS = 1_000;

export interface ContextReportPageState {
    readonly status: "loading" | "ready" | "unavailable";
    readonly page?: Page;
    readonly first?: boolean;
    // The snapshot the displayed rows belong to; a failed refresh keeps it so a later snapshot retries.
    readonly snapshot?: string;
    // The snapshot this part was last asked for, so a settled reply is not requested again.
    readonly requested?: string;
    // Set when the last request failed; the page above, if any, is the one from before it.
    readonly failed?: boolean;
    // A failure because the snapshot moved; a new summary is on its way.
    readonly stale?: boolean;
    // A request for this part is in flight. The page above stays on screen until it settles.
    readonly pending?: boolean;
}

export interface ContextReportState {
    readonly status: ReportStatus;
    readonly summary?: Summary;
    // The measurement the summary was read for. A live one can be newer than the summary's category split.
    readonly measured?: ContextState;
    readonly pages: Readonly<Partial<Record<ContextPagePart, ContextReportPageState>>>;
}

const EMPTY: ContextReportState = { status: "loading", pages: {} };

export function useContextReport(session: ActiveSession, enabled: boolean) {
    const [revision, setRevision] = useState(0);
    const [state, setState] = useState<ContextReportState>(EMPTY);
    const stateRef = useRef<ContextReportState>(EMPTY);
    // Page replies are gated on this epoch; a summary read must not invalidate them.
    const epoch = useRef(0);
    const summaryRequest = useRef(0);
    const summaryInFlight = useRef<number | undefined>(undefined);
    const requests = useRef<Partial<Record<ContextPagePart, number>>>({});
    const lastReadAt = useRef(0);
    const pending = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
    const previousStatus = useRef(session.watch.status);
    const { bridge, agentId } = session;
    const context = session.watch.context;
    const latestContext = useRef(context);
    latestContext.current = context;
    const status = session.watch.status;

    const commit = useCallback((next: ContextReportState) => {
        stateRef.current = next;
        setState(next);
    }, []);

    const cancelPending = useCallback(() => {
        if (pending.current === undefined) return;
        clearTimeout(pending.current);
        pending.current = undefined;
    }, []);

    // A full reset clears the throttle as well; an unsupported reply keeps it so a retry waits.
    const reset = useCallback((next: ContextReportState) => {
        epoch.current += 1;
        summaryRequest.current += 1;
        summaryInFlight.current = undefined;
        requests.current = {};
        lastReadAt.current = 0;
        cancelPending();
        commit(next);
    }, [cancelPending, commit]);

    // Reads the summary now, outside the throttle. Resolves with the fresh summary, or undefined when none came back.
    const readSummary = useCallback((): Promise<Summary | undefined> => {
        if (typeof bridge.contextReport !== "function") return Promise.resolve(undefined);
        pending.current = undefined;
        lastReadAt.current = Date.now();
        const token = ++summaryRequest.current;
        summaryInFlight.current = token;
        const epochAtStart = epoch.current;
        const measured = latestContext.current;
        const settle = (next: ContextReportState): void => {
            if (epoch.current !== epochAtStart || summaryInFlight.current !== token) return;
            summaryInFlight.current = undefined;
            commit(next);
        };
        const keepPrevious = (): undefined => {
            settle({
                status: stateRef.current.summary === undefined ? "unavailable" : "ready",
                summary: stateRef.current.summary,
                pages: stateRef.current.pages,
            });
            return undefined;
        };
        return bridge.contextReport(agentId, { part: "summary" }).then((result) => {
            if (result.ok && result.part === "summary") {
                settle({ status: "ready", summary: result, measured, pages: stateRef.current.pages });
                // A measurement that arrived during this read has not started one of its own.
                if (latestContext.current !== measured) setRevision((value) => value + 1);
                return result;
            }
            if (!result.ok && result.kind === "unsupported") {
                if (epoch.current !== epochAtStart || summaryInFlight.current !== token) return undefined;
                epoch.current += 1;
                summaryInFlight.current = undefined;
                requests.current = {};
                commit({ status: "unsupported", pages: {} });
                return undefined;
            }
            return keepPrevious();
        }, keepPrevious);
    }, [agentId, bridge, commit]);

    // A different agent or bridge starts from nothing; the normal effect reads the summary next.
    useEffect(() => {
        reset(EMPTY);
    }, [agentId, bridge, reset]);

    useEffect(() => () => {
        cancelPending();
        epoch.current += 1;
        summaryRequest.current += 1;
        summaryInFlight.current = undefined;
    }, [cancelPending]);

    useEffect(() => {
        const turnEnded = previousStatus.current !== "idle" && status === "idle";
        previousStatus.current = status;
        if (!enabled) {
            cancelPending();
            return;
        }
        if (context === undefined) {
            reset(EMPTY);
            return;
        }
        if (typeof bridge.contextReport !== "function") {
            reset({ status: "unsupported", pages: {} });
            return;
        }

        if (turnEnded) {
            cancelPending();
            void readSummary();
            return;
        }
        if (summaryInFlight.current !== undefined) return;
        const remaining = CONTEXT_REPORT_REFRESH_MS - (Date.now() - lastReadAt.current);
        if (lastReadAt.current === 0 || remaining <= 0) {
            cancelPending();
            void readSummary();
        } else if (pending.current === undefined) {
            pending.current = setTimeout(() => void readSummary(), remaining);
        }
    }, [agentId, bridge, context, enabled, revision, status, cancelPending, commit, reset, readSummary]);

    const loadPage = useCallback((part: ContextPagePart, cursor?: ContextPageCursor) => {
        const summary = stateRef.current.summary;
        if (summary === undefined) return;
        const epochAtStart = epoch.current;
        const requestedSnapshot = summary.snapshot;
        const request = (requests.current[part] ?? 0) + 1;
        requests.current[part] = request;
        const previous = stateRef.current.pages[part];
        commit({
            ...stateRef.current,
            pages: {
                ...stateRef.current.pages,
                [part]: {
                    status: previous?.page === undefined ? "loading" : "ready",
                    pending: true,
                    page: previous?.page,
                    first: previous?.first,
                    snapshot: previous?.snapshot,
                    requested: requestedSnapshot,
                },
            },
        });
        const failed = (stale = false): ContextReportPageState => ({
            status: previous?.page === undefined ? "unavailable" : "ready",
            page: previous?.page,
            first: previous?.first,
            snapshot: previous?.snapshot,
            requested: requestedSnapshot,
            failed: true,
            stale,
            pending: false,
        });
        const current = (): boolean => epoch.current === epochAtStart && requests.current[part] === request;
        void bridge.contextReport(agentId, { part, snapshot: requestedSnapshot, ...(cursor === undefined ? {} : { cursor }) }).then((result) => {
            if (!current()) return;
            if (!result.ok && result.kind === "stale") {
                commit({ ...stateRef.current, pages: { ...stateRef.current.pages, [part]: failed(true) } });
                setRevision((value) => value + 1);
                return;
            }
            if (result.ok && "items" in result && result.snapshot === requestedSnapshot) {
                commit({
                    ...stateRef.current,
                    pages: {
                        ...stateRef.current.pages,
                        [part]: { status: "ready", page: result, first: cursor === undefined, snapshot: requestedSnapshot, requested: requestedSnapshot, failed: false, pending: false },
                    },
                });
            } else {
                commit({ ...stateRef.current, pages: { ...stateRef.current.pages, [part]: failed() } });
            }
        }, () => {
            if (!current()) return;
            commit({ ...stateRef.current, pages: { ...stateRef.current.pages, [part]: failed() } });
        });
    }, [agentId, bridge, commit]);

    const releasePage = useCallback((part: ContextPagePart) => {
        requests.current[part] = (requests.current[part] ?? 0) + 1;
        const pages = { ...stateRef.current.pages };
        delete pages[part];
        commit({ ...stateRef.current, pages });
    }, [commit]);

    return { ...state, loadPage, releasePage, refreshSummary: readSummary };
}
