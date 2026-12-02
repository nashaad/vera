import { useEffect, useState } from "react";

import type {
    BackgroundTaskCursor,
    BackgroundTaskPage,
    BackgroundTaskRequest,
    BackgroundTaskResponse,
    BackgroundTaskRow,
} from "../protocol/backgroundTaskFacts.ts";

export type BackgroundTaskSend = (request: BackgroundTaskRequest) => Promise<BackgroundTaskResponse>;

const PAGE_SIZE = 50;
const COUNT_POLL_MS = 3_000;
const LIST_POLL_MS = 2_000;
const UNAVAILABLE = "Background commands are unavailable.";

export interface BackgroundTaskCount {
    readonly running: number;
    readonly oldestStartedAt?: number;
    readonly unavailable: number;
}

export interface BackgroundTaskList {
    readonly rows: readonly BackgroundTaskRow[];
    readonly runningCount: number;
    readonly unavailable: number;
    readonly hasMore: boolean;
    // Pages the rows cover, which trails the number asked for while one loads.
    readonly pages: number;
}

async function listPage(send: BackgroundTaskSend, limit: number, after?: BackgroundTaskCursor): Promise<BackgroundTaskPage> {
    const response = await send({ action: "list", limit, ...(after === undefined ? {} : { after }) });
    if (response.error !== undefined) throw new Error(response.error);
    if (response.result === null || response.result === undefined || !("commands" in response.result)) {
        throw new Error("The host did not return a task list.");
    }
    return response.result;
}

async function listPages(send: BackgroundTaskSend, count: number): Promise<BackgroundTaskList> {
    let page = await listPage(send, PAGE_SIZE);
    const runningCount = page.runningCount;
    const rows = [...page.commands];
    let unavailable = page.unavailable;
    let pages = 1;
    while (pages < count && page.hasMore && page.nextCursor !== undefined) {
        page = await listPage(send, PAGE_SIZE, page.nextCursor);
        rows.push(...page.commands);
        unavailable = Math.max(unavailable, page.unavailable);
        pages += 1;
    }
    return { rows, runningCount, unavailable, hasMore: page.hasMore, pages };
}

// Runs one load at a time and waits between them.
function poll(load: () => Promise<void>, fail: (error: unknown) => void, delay: number): () => void {
    let live = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const turn = async (): Promise<void> => {
        try {
            await load();
        } catch (error) {
            if (live) fail(error);
        } finally {
            if (live) timer = setTimeout(() => void turn(), delay);
        }
    };
    void turn();
    return () => {
        live = false;
        if (timer !== undefined) clearTimeout(timer);
    };
}

/** Running commands across the app, undefined while the host cannot be asked. */
export function useBackgroundTaskCount(send: BackgroundTaskSend | undefined, attached: boolean): BackgroundTaskCount | undefined {
    const [count, setCount] = useState<BackgroundTaskCount>();
    useEffect(() => {
        if (!attached || send === undefined) {
            setCount(undefined);
            return;
        }
        let live = true;
        const stop = poll(async () => {
            const page = await listPage(send, 0);
            if (!live) return;
            setCount({
                running: page.runningCount,
                unavailable: page.unavailable,
                ...(page.oldestRunningStartedAt === undefined ? {} : { oldestStartedAt: page.oldestRunningStartedAt }),
            });
        }, () => setCount(undefined), COUNT_POLL_MS);
        return () => {
            live = false;
            stop();
        };
    }, [send, attached]);
    return count;
}

/** The first `pages` pages of commands, read again until the caller unmounts. */
export function useBackgroundTaskList(send: BackgroundTaskSend | undefined, pages: number, version: number) {
    const [list, setList] = useState<BackgroundTaskList>();
    const [error, setError] = useState<string>();
    useEffect(() => {
        if (send === undefined) {
            setError(UNAVAILABLE);
            return;
        }
        let live = true;
        const stop = poll(async () => {
            const next = await listPages(send, pages);
            if (!live) return;
            setList(next);
            setError(undefined);
        }, (caught) => setError(caught instanceof Error ? caught.message : UNAVAILABLE), LIST_POLL_MS);
        return () => {
            live = false;
            stop();
        };
    }, [send, pages, version]);
    return { list, error };
}

/** The current time, moving each second while `running` is true. */
export function useNow(running: boolean): number {
    const [now, setNow] = useState(() => Date.now());
    useEffect(() => {
        if (!running) return;
        setNow(Date.now());
        const timer = setInterval(() => setNow(Date.now()), 1_000);
        return () => clearInterval(timer);
    }, [running]);
    return now;
}
