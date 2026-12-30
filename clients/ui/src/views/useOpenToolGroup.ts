import { useCallback, useEffect, useRef, useState } from "react";

import type { ContextPageCursor, ContextPageItem, ContextToolGroup, ContextToolGroupKind } from "../../../../src/core-extensions/context/context-data.ts";
import type { ContextReportPageState, ContextReportState } from "../session/useContextReport.ts";
import { readGroupItems } from "./context-tools.ts";

type Summary = NonNullable<ContextReportState["summary"]>;

export interface OpenGroup {
    readonly key: string;
    readonly kind: ContextToolGroupKind;
}

export type OpenGroupStatus = "idle" | "loading" | "ready" | "unavailable";

export interface OpenToolGroup {
    readonly open: OpenGroup | undefined;
    readonly tools: readonly ContextPageItem[];
    readonly status: OpenGroupStatus;
    readonly toggle: (group: OpenGroup) => void;
}

interface HookOptions {
    readonly summary: ContextReportState["summary"];
    readonly page: ContextReportPageState | undefined;
    readonly loadPage: (part: "tool-inventory", cursor?: ContextPageCursor) => void;
    readonly releasePage: (part: "tool-inventory") => void;
    // Reads a fresh summary. Resolves undefined when none came back.
    readonly refreshSummary: () => Promise<Summary | undefined>;
    readonly turnEnd: number;
}

// One request in flight. `first` replaces the list; later pages append to it.
interface Waiting {
    readonly first: boolean;
    readonly retried: boolean;
    readonly snapshot: string | undefined;
}

const SAME_GROUP = (left: OpenGroup, right: OpenGroup): boolean => left.key === right.key && left.kind === right.kind;

export function useOpenToolGroup({ summary, page, loadPage, releasePage, refreshSummary, turnEnd }: HookOptions): OpenToolGroup {
    const [open, setOpen] = useState<OpenGroup | undefined>(undefined);
    const [tools, setTools] = useState<readonly ContextPageItem[]>([]);
    const [status, setStatus] = useState<OpenGroupStatus>("idle");
    const openRef = useRef<OpenGroup | undefined>(undefined);
    const collected = useRef<ContextPageItem[]>([]);
    // Rows on screen, so a reload that is still arriving never shortens the list.
    const shown = useRef(0);
    const waiting = useRef<Waiting | undefined>(undefined);
    // Bumped whenever the open group changes, so a late retry for an old group is dropped.
    const generation = useRef(0);
    const summaryRef = useRef(summary);
    summaryRef.current = summary;
    const lastTurnEnd = useRef(turnEnd);

    const close = useCallback((): void => {
        generation.current += 1;
        openRef.current = undefined;
        waiting.current = undefined;
        collected.current = [];
        shown.current = 0;
        releasePage("tool-inventory");
        setOpen(undefined);
        setTools([]);
        setStatus("idle");
    }, [releasePage]);

    const requestFrom = useCallback((first: boolean, retried: boolean, source: Summary | undefined): void => {
        const group = openRef.current;
        if (group === undefined) return;
        const start = findGroup(source?.inventory?.tool_groups, group)?.start;
        if (start === undefined) {
            close();
            return;
        }
        waiting.current = { first, retried, snapshot: source?.snapshot };
        loadPage("tool-inventory", { component: start, part: 0 });
    }, [close, loadPage]);

    const giveUp = useCallback((): void => {
        collected.current = [];
        shown.current = 0;
        setTools([]);
        setStatus("unavailable");
    }, []);

    // One retry, from a summary read now. A failed read, the same snapshot, or a second miss ends in unavailable.
    const retryOrFail = useCallback((request: Waiting): void => {
        if (request.retried) {
            giveUp();
            return;
        }
        const started = generation.current;
        void refreshSummary().then((fresh) => {
            if (generation.current !== started) return;
            if (fresh === undefined || fresh.snapshot === request.snapshot) {
                giveUp();
                return;
            }
            requestFrom(true, true, fresh);
        });
    }, [giveUp, refreshSummary, requestFrom]);

    const consumePage = useCallback((request: Waiting, items: readonly ContextPageItem[], next: ContextPageCursor | undefined): void => {
        const group = openRef.current;
        if (group === undefined) return;
        const read = readGroupItems(items, group.key, group.kind);
        if (!read.matched) {
            retryOrFail(request);
            return;
        }
        collected.current = request.first ? [...read.tools] : [...collected.current, ...read.tools];
        const more = !read.ended && next !== undefined;
        if (!more || collected.current.length >= shown.current) {
            shown.current = collected.current.length;
            setTools(collected.current);
        }
        if (more) {
            waiting.current = { first: false, retried: request.retried, snapshot: request.snapshot };
            loadPage("tool-inventory", next);
            return;
        }
        setStatus("ready");
    }, [loadPage, retryOrFail]);

    // A page reply settles when its request leaves "pending"; a failed one keeps the old page.
    useEffect(() => {
        const request = waiting.current;
        if (request === undefined || page === undefined || page.pending === true) return;
        waiting.current = undefined;
        if (page.failed === true || page.page === undefined) {
            if (page.stale === true) {
                retryOrFail(request);
            } else {
                giveUp();
            }
            return;
        }
        consumePage(request, page.page.items, page.page.next);
    }, [page, consumePage, retryOrFail, giveUp]);

    // A finished turn reloads the open group in place; the old rows stay until the new first page arrives.
    useEffect(() => {
        if (lastTurnEnd.current === turnEnd) return;
        lastTurnEnd.current = turnEnd;
        if (openRef.current === undefined) return;
        requestFrom(true, false, summaryRef.current);
    }, [turnEnd, requestFrom]);

    const toggle = useCallback((group: OpenGroup): void => {
        const current = openRef.current;
        close();
        if (current !== undefined && SAME_GROUP(current, group)) return;
        openRef.current = group;
        setOpen(group);
        setStatus("loading");
        requestFrom(true, false, summaryRef.current);
    }, [close, requestFrom]);

    return { open, tools, status, toggle };
}

function findGroup(groups: readonly ContextToolGroup[] | undefined, group: OpenGroup): ContextToolGroup | undefined {
    return groups?.find((candidate) => candidate.key === group.key && candidate.kind === group.kind);
}
