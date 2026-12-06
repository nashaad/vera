import { useCallback, useEffect, useRef, useState } from "react";

import type { ContextPageCursor, ContextPagePart } from "../../../../src/core-extensions/context/context-data.ts";
import type { ContextReportResult } from "../protocol/context-report.ts";
import type { ActiveSession } from "./activeSession.ts";

type Summary = Extract<ContextReportResult, { readonly ok: true; readonly part: "summary" }>;
type Page = Extract<ContextReportResult, { readonly ok: true; readonly items: readonly unknown[] }>;

type ReportStatus = "loading" | "ready" | "unsupported" | "unavailable";

export interface ContextReportPageState {
    readonly status: "loading" | "ready" | "unavailable";
    readonly page?: Page;
    readonly first?: boolean;
}

export interface ContextReportState {
    readonly status: ReportStatus;
    readonly summary?: Summary;
    readonly pages: Readonly<Partial<Record<ContextPagePart, ContextReportPageState>>>;
}

export function useContextReport(session: ActiveSession, enabled: boolean) {
    const [revision, setRevision] = useState(0);
    const [state, setState] = useState<ContextReportState>({ status: "loading", pages: {} });
    const generation = useRef(0);
    const requests = useRef<Partial<Record<ContextPagePart, number>>>({});
    const { bridge, agentId } = session;
    const context = session.watch.context;

    useEffect(() => {
        const current = ++generation.current;
        requests.current = {};
        setState({ status: "loading", pages: {} });
        if (!enabled || context === undefined) return;
        if (typeof bridge.contextReport !== "function") {
            setState({ status: "unsupported", pages: {} });
            return;
        }
        void bridge.contextReport(agentId, { part: "summary" }).then((result) => {
            if (generation.current !== current) return;
            if (result.ok && result.part === "summary") {
                setState({ status: "ready", summary: result, pages: {} });
            } else {
                setState({ status: !result.ok && result.kind === "unsupported" ? "unsupported" : "unavailable", pages: {} });
            }
        }, () => {
            if (generation.current === current) setState({ status: "unavailable", pages: {} });
        });
        return () => { generation.current += 1; };
    }, [agentId, bridge, context, enabled, revision]);

    const loadPage = useCallback((part: ContextPagePart, cursor?: ContextPageCursor) => {
        const summary = state.summary;
        if (summary === undefined) return;
        const current = generation.current;
        const request = (requests.current[part] ?? 0) + 1;
        requests.current[part] = request;
        setState((previous) => ({ ...previous, pages: { ...previous.pages, [part]: { status: "loading" } } }));
        void bridge.contextReport(agentId, { part, snapshot: summary.snapshot, ...(cursor === undefined ? {} : { cursor }) }).then((result) => {
            if (generation.current !== current || requests.current[part] !== request) return;
            if (!result.ok && result.kind === "stale") {
                generation.current += 1;
                setState({ status: "loading", pages: {} });
                setRevision((value) => value + 1);
                return;
            }
            if (result.ok && "items" in result && result.snapshot === summary.snapshot) {
                setState((previous) => ({ ...previous, pages: { ...previous.pages, [part]: { status: "ready", page: result, first: cursor === undefined } } }));
            } else {
                setState((previous) => ({ ...previous, pages: { ...previous.pages, [part]: { status: "unavailable" } } }));
            }
        }, () => {
            if (generation.current === current && requests.current[part] === request) {
                setState((previous) => ({ ...previous, pages: { ...previous.pages, [part]: { status: "unavailable" } } }));
            }
        });
    }, [agentId, bridge, state.summary]);

    const releasePage = useCallback((part: ContextPagePart) => {
        requests.current[part] = (requests.current[part] ?? 0) + 1;
        setState((previous) => {
            const pages = { ...previous.pages };
            delete pages[part];
            return { ...previous, pages };
        });
    }, []);

    return { ...state, loadPage, releasePage };
}
