import { AgentAttachError, type AttachedAgentClient } from "./attached-client.ts";
import { HostProtocolMismatchError } from "./lockfile.ts";
import { attachSettled, receiveWithin, release } from "./session-attach.ts";
import { readSessionStatusThroughHost, type SessionStatus } from "./session-status-client.ts";

export type AttentionOutcome = "idle" | "failed" | "waiting" | "gone" | "timeout";

export interface AttentionResult {
    readonly outcome: AttentionOutcome;
    readonly status?: SessionStatus;
}

export interface WaitForAttentionOptions {
    readonly timeoutMs: number;
    readonly signal?: AbortSignal;
    readonly reattachWindowMs?: number;
}

type Step = AttentionResult | "reattach" | "deadline";

interface Attempt {
    attachedAt?: number;
    readAt?: number;
}

const DEFAULT_REATTACH_WINDOW_MS = 30_000;
const RETRY_MS = 500;
const STABLE_MS = 5_000;
const MAX_SETTLE_MS = 1_000;
const TIMEOUT_READ_MS = 2_000;
const QUIET_MS = 150;
// Updates only wake the watcher; the fresh status read decides.
const WAKE_TYPES: ReadonlySet<string> = new Set([
    "status",
    "ui_request",
    "ui_request_closed",
    "turn_finished",
    "prompt_admission",
    "prompt_rejected",
    "prompt_withdrawn",
    "prompt_queue",
    "agent_failed",
    "history",
]);

export async function waitForAttentionThroughHost(
    socketPath: () => Promise<string>,
    agentId: string,
    options: WaitForAttentionOptions,
): Promise<AttentionResult> {
    const deadline = Date.now() + options.timeoutMs;
    const reattachWindowMs = options.reattachWindowMs ?? DEFAULT_REATTACH_WINDOW_MS;
    const signal = options.signal;
    let reached = false;
    let outageStart: number | undefined;
    for (;;) {
        signal?.throwIfAborted();
        const attempt: Attempt = {};
        let step: Step;
        let failure: unknown;
        try {
            step = await attemptOnce(socketPath, agentId, deadline, signal, attempt);
        } catch (error) {
            if (isNotFound(error)) return { outcome: "gone" };
            signal?.throwIfAborted();
            // Before any host answered there is nothing to reconnect to.
            if (error instanceof HostProtocolMismatchError || (!reached && attempt.attachedAt === undefined)) throw error;
            step = "reattach";
            failure = error;
        }
        if (attempt.attachedAt !== undefined) reached = true;
        // A watch that read a status and held ends any earlier outage; quick drops keep counting.
        if (attempt.readAt !== undefined && Date.now() - attempt.readAt >= STABLE_MS) outageStart = undefined;
        if (step === "deadline") return timeoutResult(socketPath, agentId, signal);
        if (step !== "reattach") return step;
        outageStart ??= Date.now();
        if (Date.now() >= deadline) return timeoutResult(socketPath, agentId, signal);
        if (Date.now() - outageStart >= reattachWindowMs) {
            throw failure ?? new Error("The host keeps dropping the session's updates");
        }
        await sleep(Math.min(RETRY_MS, deadline - Date.now()), signal);
    }
}

async function attemptOnce(
    socketPath: () => Promise<string>,
    agentId: string,
    deadline: number,
    signal: AbortSignal | undefined,
    attempt: Attempt,
): Promise<Step> {
    const socket = await socketPath();
    // The watcher attaches before the read so a turn that ends in between is still seen.
    const attach = attachSettled(socket, agentId);
    const releaseLate = (): void => {
        attach.then((session) => release(session.client), () => undefined);
    };
    let attached;
    try {
        attached = await bounded(attach, deadline, signal);
    } catch (error) {
        releaseLate();
        throw error;
    }
    if (attached === "deadline") {
        releaseLate();
        return "deadline";
    }
    const { client } = attached;
    attempt.attachedAt = Date.now();
    const closeOnAbort = (): void => client.close();
    signal?.addEventListener("abort", closeOnAbort, { once: true });
    try {
        // An abort during the attach fired before the listener existed.
        signal?.throwIfAborted();
        const first = await bounded(decide(socket, agentId), deadline, signal);
        if (first !== undefined) return first;
        attempt.readAt = Date.now();
        return await watchOnce(client, socket, agentId, deadline, signal);
    } finally {
        signal?.removeEventListener("abort", closeOnAbort);
        // The result does not wait on a slow detach.
        void release(client);
    }
}

async function watchOnce(
    client: AttachedAgentClient,
    socket: string,
    agentId: string,
    deadline: number,
    signal: AbortSignal | undefined,
): Promise<Step> {
    for (;;) {
        const left = deadline - Date.now();
        if (left <= 0) return "deadline";
        let update;
        try {
            update = await receiveWithin(client, left);
        } catch {
            return "reattach";
        }
        if (update === undefined) return "deadline";
        if (!WAKE_TYPES.has(update.type)) continue;
        try {
            await settle(client, deadline);
        } catch {
            return "reattach";
        }
        const result = await bounded(decide(socket, agentId), deadline, signal);
        if (result !== undefined) return result;
    }
}

// Waits for the stream to be quiet for QUIET_MS so one turn change yields one read.
// A busy stream gets read after MAX_SETTLE_MS anyway.
async function settle(client: AttachedAgentClient, deadline: number): Promise<void> {
    const until = Math.min(deadline, Date.now() + MAX_SETTLE_MS);
    for (;;) {
        const ms = Math.min(QUIET_MS, until - Date.now());
        if (ms <= 0) return;
        if ((await receiveWithin(client, ms)) === undefined) return;
    }
}

// After a finished turn the next queued prompt is already released, so held prompts wait for a person.
async function decide(socket: string, agentId: string): Promise<AttentionResult | undefined> {
    const status = await readSessionStatusThroughHost(socket, agentId);
    if (status.state === "waiting") return { outcome: "waiting", status };
    if (status.state !== "idle" || status.queuedPrompts > status.heldPrompts) return undefined;
    if (status.failure !== undefined) return { outcome: "failed", status };
    return { outcome: "idle", status };
}

async function timeoutResult(
    socketPath: () => Promise<string>,
    agentId: string,
    signal: AbortSignal | undefined,
): Promise<AttentionResult> {
    try {
        const read = (async () => readSessionStatusThroughHost(await socketPath(), agentId))();
        const status = await bounded(read, Date.now() + TIMEOUT_READ_MS, signal);
        return status === "deadline" ? { outcome: "timeout" } : { outcome: "timeout", status };
    } catch {
        signal?.throwIfAborted();
        return { outcome: "timeout" };
    }
}

// Settles with the work, "deadline" once the deadline passes, or rejects on abort.
// Work left behind releases its own connection.
function bounded<T>(work: Promise<T>, deadline: number, signal: AbortSignal | undefined): Promise<T | "deadline"> {
    work.catch(() => undefined);
    return new Promise<T | "deadline">((resolve, reject) => {
        const onAbort = (): void => finish(() => reject(signal?.reason));
        const timer = setTimeout(() => finish(() => resolve("deadline")), Math.max(0, deadline - Date.now()));
        const finish = (settle: () => void): void => {
            clearTimeout(timer);
            signal?.removeEventListener("abort", onAbort);
            settle();
        };
        if (signal?.aborted === true) {
            onAbort();
            return;
        }
        signal?.addEventListener("abort", onAbort, { once: true });
        work.then((value) => finish(() => resolve(value)), (error: unknown) => finish(() => reject(error)));
    });
}

function isNotFound(error: unknown): boolean {
    return error instanceof AgentAttachError && error.reason === "not_found";
}

function sleep(ms: number, signal: AbortSignal | undefined): Promise<void> {
    return new Promise((resolve, reject) => {
        const onAbort = (): void => {
            clearTimeout(timer);
            reject(signal?.reason);
        };
        const timer = setTimeout(() => {
            signal?.removeEventListener("abort", onAbort);
            resolve();
        }, Math.max(0, ms));
        if (signal?.aborted === true) onAbort();
        else signal?.addEventListener("abort", onAbort, { once: true });
    });
}
