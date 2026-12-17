import { AgentAttachError, attachAgent, type AttachedAgentClient } from "./attached-client.ts";
import { STDIO_CAPABILITIES } from "./capabilities.ts";
import { isSessionLiveThroughHost } from "./session-live-client.ts";
import type { AgentUpdate, HistoryUpdate, UiRequestUpdate } from "../engine/protocol.ts";
import type { PromptQueueState } from "../engine/prompt-queue.ts";

export interface SettledSession {
    readonly client: AttachedAgentClient;
    readonly history: HistoryUpdate;
    readonly queue: PromptQueueState | undefined;
    readonly request: UiRequestUpdate | undefined;
}

const REQUEST_WAIT_MS = 2_000;
const HOST_WAIT_MS = 10_000;
// The attach snapshot can carry a stale prompt queue; the host corrects it straight after.
const REPLAY_WAIT_MS = 50;

export async function attachSettled(socketPath: string, agentId: string): Promise<SettledSession> {
    // A closed durable session is restored on attach, so check liveness first.
    if (await isSessionLiveThroughHost(socketPath, agentId, HOST_WAIT_MS) === false) {
        throw new AgentAttachError(`No live session has the id ${agentId}`, "not_found");
    }
    const client = await attachAgent({
        socketPath,
        agentId,
        requestedCapabilities: STDIO_CAPABILITIES,
        signal: AbortSignal.timeout(HOST_WAIT_MS),
    });
    try {
        const history = await receiveWithin(client, HOST_WAIT_MS);
        if (history === undefined) throw new Error("Host did not send the session's state");
        if (history.type !== "history") throw new Error("Attached agent did not begin with history");
        let queue = history.promptQueue;
        let request: UiRequestUpdate | undefined;
        const apply = (update: AgentUpdate): void => {
            if (update.type === "prompt_queue") queue = update.queue;
            else if (update.type === "ui_request") request = update;
            else if (update.type === "ui_request_closed" && request?.requestId === update.requestId) request = undefined;
        };
        if (history.status === "waiting") {
            const deadline = Date.now() + REQUEST_WAIT_MS;
            while (request === undefined) {
                const update = await receiveWithin(client, deadline - Date.now());
                if (update === undefined) break;
                apply(update);
            }
        }
        for (;;) {
            const update = await receiveWithin(client, REPLAY_WAIT_MS);
            if (update === undefined) break;
            apply(update);
        }
        return { client, history, queue, request };
    } catch (error) {
        await release(client);
        throw error;
    }
}

export async function release(client: AttachedAgentClient): Promise<void> {
    if (client.closed) return;
    try {
        await withinHostWait(client.detach(), "detach");
    } catch {
        client.close();
    }
}

export async function receiveWithin(client: AttachedAgentClient, ms: number): Promise<AgentUpdate | undefined> {
    if (ms <= 0) return undefined;
    const timer = new AbortController();
    const handle = setTimeout(() => timer.abort(), ms);
    try {
        return await client.receive(timer.signal);
    } catch (error) {
        if (timer.signal.aborted) return undefined;
        throw error;
    } finally {
        clearTimeout(handle);
    }
}

// Bounds a host call that has no signal of its own; the caller releases the client.
export async function withinHostWait<T>(work: Promise<T>, what: string, ms = HOST_WAIT_MS): Promise<T> {
    let handle: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<never>((_, reject) => {
        handle = setTimeout(() => reject(new Error(`Host did not answer the ${what}`)), ms);
    });
    try {
        return await Promise.race([work, timeout]);
    } finally {
        clearTimeout(handle);
    }
}
