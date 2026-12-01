import type { ArcEvent, EventKind, EventListOptions } from "../../packages/arc/src/types.ts";
import { ArcTransportError, type ArcHostClient } from "../../src/host/arc-client.ts";
import { decodeWaitCursor, encodeWaitCursor, type WaitPosition } from "./arc-wait-cursor.ts";
import { bounded, checkExtraPositionals, parseFlags } from "./arc-flags.ts";
import { arcErrorMessage, arcStoreUnavailable } from "./arc-format.ts";

interface Output {
    write(text: string): unknown;
}

interface WaitOptions {
    task?: string;
    topic?: string;
    kinds?: Set<EventKind>;
    excludeSession?: string;
    since?: WaitPosition;
    timeoutMs: number;
}

const eventKinds: readonly EventKind[] = [
    "create", "edit", "status", "dep_add", "dep_drop", "comment", "close", "archive",
    "publish", "start", "review", "done", "fail", "release", "block", "unblock",
];
const pageSize = 50;
const pagesPerCycle = 4;
const pollIntervalMs = 1_000;
const requestTimeoutMs = 10_000;

class WaitRequestTimeout extends Error {
    constructor() {
        super("Arc host request timed out");
        this.name = "WaitRequestTimeout";
    }
}

function parseOptions(args: readonly string[]): WaitOptions {
    const parsed = parseFlags(args, ["task", "topic", "kind", "excludeSession", "since", "timeout"], [], false);
    checkExtraPositionals(parsed, 0);
    const values = parsed.values as Record<string, string | undefined>;
    const timeout = values.timeout ?? "0";
    if (!/^\d+$/.test(timeout)) throw new Error("--timeout needs a non-negative integer number of seconds");
    const seconds = Number(timeout);
    if (!Number.isSafeInteger(seconds) || seconds > Math.floor(Number.MAX_SAFE_INTEGER / 1_000)) {
        throw new Error("--timeout is too large");
    }
    const task = values.task;
    const excludeSession = values.excludeSession;
    if (task !== undefined && task.trim() === "") throw new Error("--task needs a task reference");
    if (excludeSession !== undefined && excludeSession.trim() === "") throw new Error("--exclude-session needs a session ID");
    const kindValue = values.kind;
    let kinds: Set<EventKind> | undefined;
    if (kindValue !== undefined) {
        const parts = kindValue.split(",").map((part) => part.trim());
        if (parts.length > eventKinds.length || parts.some((part) => !eventKinds.includes(part as EventKind))) {
            throw new Error("invalid event kind");
        }
        kinds = new Set(parts as EventKind[]);
    }
    const since = values.since;
    return {
        ...(task === undefined ? {} : { task }),
        ...(values.topic === undefined ? {} : { topic: values.topic }),
        ...(kinds === undefined ? {} : { kinds }),
        ...(excludeSession === undefined ? {} : { excludeSession }),
        ...(since === undefined ? {} : { since: decodeWaitCursor(since) }),
        timeoutMs: seconds * 1_000,
    };
}

function remainingMs(deadline: number): number {
    return deadline === Infinity ? Infinity : Math.max(0, deadline - performance.now());
}

async function requestBeforeDeadline<T>(deadline: number, call: (signal: AbortSignal) => Promise<T>): Promise<T> {
    const remaining = remainingMs(deadline);
    if (remaining <= 0) throw new WaitRequestTimeout();
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timedOut = new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => {
            reject(new WaitRequestTimeout());
            controller.abort();
        }, Math.min(remaining, requestTimeoutMs));
    });
    try {
        const result = await Promise.race([call(controller.signal), timedOut]);
        if (remainingMs(deadline) <= 0) throw new WaitRequestTimeout();
        return result;
    } finally {
        if (timer !== undefined) clearTimeout(timer);
    }
}

function matches(event: ArcEvent, options: WaitOptions, taskId: string | undefined): boolean {
    if (taskId !== undefined && event.taskId !== taskId) return false;
    if (options.topic !== undefined && event.topic !== options.topic) return false;
    if (options.kinds !== undefined && !options.kinds.has(event.kind)) return false;
    if (options.excludeSession !== undefined && event.author.sessionId === options.excludeSession) return false;
    return true;
}

function printTimeout(output: Output, position: WaitPosition): number {
    output.write(`${JSON.stringify({ event: null, cursor: encodeWaitCursor(position), timed_out: true })}\n`);
    return 2;
}

async function pause(deadline: number): Promise<void> {
    const delay = Math.min(pollIntervalMs, remainingMs(deadline));
    if (delay > 0) await new Promise<void>((resolve) => setTimeout(resolve, delay));
}

export async function runArcWait(
    args: readonly string[],
    factory: () => Promise<ArcHostClient>,
    output: Output,
    errorOutput: Output,
): Promise<number> {
    let position: WaitPosition | undefined;
    let deadline = Infinity;
    try {
        const options = parseOptions(args);
        const client = await factory();
        deadline = options.timeoutMs === 0 ? Infinity : performance.now() + options.timeoutMs;
        const status = await requestBeforeDeadline(deadline, (signal) => client.status({ signal }));
        if (status.state !== "ready") throw new Error(arcStoreUnavailable);
        let taskId: string | undefined;
        if (options.task !== undefined) {
            const task = await requestBeforeDeadline(deadline, (signal) => client.resolveTaskRef(options.task!, { signal }));
            if (task === null) throw new Error(`task not found: ${bounded(options.task)}`);
            taskId = task;
        }
        if (options.since !== undefined) {
            if (options.since.account !== status.account || options.since.place !== status.place) {
                throw new Error("wait cursor belongs to another account or place");
            }
            position = { ...options.since };
        } else {
            const tail = await requestBeforeDeadline(deadline, (signal) => client.getEventTail({ signal }));
            position = { account: status.account, place: status.place, sequence: tail.sequence };
        }
        let pageCursor: string | null = null;
        while (true) {
            if (remainingMs(deadline) <= 0) return printTimeout(output, position);
            for (let pageNumber = 0; pageNumber < pagesPerCycle; pageNumber++) {
                const pageOptions: EventListOptions = pageCursor === null
                    ? { afterSequence: position.sequence, limit: pageSize }
                    : { cursor: pageCursor, limit: pageSize };
                let page;
                try {
                    page = await requestBeforeDeadline(deadline, (signal) => client.listEvents(pageOptions, { signal }));
                } catch (error) {
                    if (remainingMs(deadline) <= 0) return printTimeout(output, position);
                    if (!(error instanceof ArcTransportError) && !(error instanceof WaitRequestTimeout)) throw error;
                    break;
                }
                if (page.items.length > pageSize || (page.items.length === 0 && page.nextCursor !== null)
                    || (page.nextCursor !== null && page.nextCursor === pageCursor)) {
                    throw new Error("host returned an invalid event page");
                }
                for (const event of page.items) {
                    if (remainingMs(deadline) <= 0) return printTimeout(output, position);
                    if (!Number.isSafeInteger(event.seq) || event.seq <= position.sequence) {
                        throw new Error("host returned events out of sequence");
                    }
                    position.sequence = event.seq;
                    if (matches(event, options, taskId)) {
                        output.write(`${JSON.stringify({ event, cursor: encodeWaitCursor(position) })}\n`);
                        return 0;
                    }
                }
                pageCursor = page.nextCursor;
                if (pageCursor === null) break;
            }
            await pause(deadline);
        }
    } catch (error) {
        if (error instanceof WaitRequestTimeout && position !== undefined && remainingMs(deadline) <= 0) {
            return printTimeout(output, position);
        }
        const detail = error instanceof Error ? error.message : String(error);
        errorOutput.write(`vera arc: ${arcErrorMessage(detail)}\n`);
        return 1;
    }
}
