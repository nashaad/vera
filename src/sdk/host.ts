import { resolve } from "node:path";

import { createHostLockfile } from "../host/lockfile.ts";
import {
    sendPromptThroughHost,
    startSessionThroughHost,
    type SendOutcome,
} from "../host/session-control-client.ts";
import { readSessionStatusThroughHost, type SessionStatus } from "../host/session-status-client.ts";
import { waitForAttentionThroughHost, type AttentionResult } from "../host/session-wait-client.ts";

export { SessionNameError } from "../host/session-control-client.ts";
export type { SessionStatus } from "../host/session-status-client.ts";
export type { AttentionOutcome, AttentionResult } from "../host/session-wait-client.ts";

export interface HostSessionStart {
    readonly workspace: string;
    readonly name?: string;
    readonly model?: string;
    readonly effort?: string;
    readonly permissionMode?: string;
    readonly agent?: string;
}

export interface HostWaitOptions {
    readonly timeoutMs?: number;
    readonly signal?: AbortSignal;
}

export interface VeraHost {
    start(options: HostSessionStart): Promise<string>;
    send(agentId: string, text: string): Promise<SendOutcome>;
    status(agentId: string): Promise<SessionStatus>;
    wait(agentId: string, options?: HostWaitOptions): Promise<AttentionResult>;
}

const DEFAULT_WAIT_MS = 3_600_000;
const MAX_WAIT_MS = 86_400_000;
const NO_HOST_MESSAGE = "No live Vera host. Start one with `vera`.";

export async function connectHost(): Promise<VeraHost> {
    if (await createHostLockfile().read() === undefined) throw new Error(NO_HOST_MESSAGE);
    return {
        async start(options) {
            requireText(options.workspace, "workspace");
            const socket = await liveSocket();
            return startSessionThroughHost(socket, {
                workspace: resolve(options.workspace),
                ...(options.name === undefined ? {} : { name: options.name }),
                ...(options.model === undefined ? {} : { model: options.model }),
                ...(options.effort === undefined ? {} : { effort: options.effort }),
                ...(options.permissionMode === undefined ? {} : { approvalMode: options.permissionMode }),
                ...(options.agent === undefined ? {} : { agent: options.agent }),
            });
        },
        async send(agentId, text) {
            requireText(agentId, "agentId");
            requireText(text, "text");
            return sendPromptThroughHost(await liveSocket(), agentId, text);
        },
        async status(agentId) {
            requireText(agentId, "agentId");
            return readSessionStatusThroughHost(await liveSocket(), agentId);
        },
        async wait(agentId, options = {}) {
            requireText(agentId, "agentId");
            const timeoutMs = options.timeoutMs ?? DEFAULT_WAIT_MS;
            if (!Number.isFinite(timeoutMs) || timeoutMs <= 0 || timeoutMs > MAX_WAIT_MS) {
                throw new TypeError("timeoutMs must be above 0 and at most 24 hours");
            }
            return waitForAttentionThroughHost(liveSocket, agentId, { timeoutMs, signal: options.signal });
        },
    };
}

// Re-read on every call: a host restart can republish the socket.
async function liveSocket(): Promise<string> {
    const record = await createHostLockfile().read();
    if (record === undefined) throw new Error(NO_HOST_MESSAGE);
    return record.socket_path;
}

function requireText(value: unknown, name: string): void {
    if (typeof value !== "string" || value.trim() === "") {
        throw new TypeError(`${name} must be a non-empty string`);
    }
}
