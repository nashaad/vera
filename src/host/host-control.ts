import { createConnection, type Socket } from "node:net";

import { parseHostCapabilities } from "./capabilities.ts";
import type { StopRefusalReason, StopWaitTarget } from "./stop-when-idle.ts";
import type { HostRequester } from "./requester.ts";

export type HostRole = "host" | "worker";

// A missing role means "host": hosts that predate roles do not send the field.
export interface HostIdentity {
    readonly pid: number;
    readonly started_at: string;
    readonly protocol_version?: number;
    readonly minimum_compatible_protocol_version?: number;
    readonly build_id?: string;
    readonly role?: HostRole;
    readonly worker_id?: string;
    readonly worker_generation?: number;
    readonly worker_index?: number;
    readonly worker_count?: number;
    readonly workers_ready?: number;
    readonly capabilities?: readonly string[];
}

export function isPositiveSafeInteger(value: unknown): value is number {
    return Number.isSafeInteger(value) && (value as number) > 0;
}

export function isNonNegativeSafeInteger(value: unknown): value is number {
    return Number.isSafeInteger(value) && (value as number) >= 0;
}

export function requestHostIdentity(
    socketPath: string,
): Promise<HostIdentity | undefined> {
    return new Promise((resolve) => {
        let socket: Socket;
        try {
            socket = createConnection(socketPath);
        } catch {
            resolve(undefined);
            return;
        }
        let finished = false;
        let buffered = "";
        const deadline = setTimeout(() => finish(undefined), 250);
        const finish = (identity: HostIdentity | undefined): void => {
            if (finished) {
                return;
            }
            finished = true;
            clearTimeout(deadline);
            socket.destroy();
            resolve(identity);
        };
        socket.setEncoding("utf8");
        socket.once("connect", () => {
            socket.write(`${JSON.stringify({ type: "host_identity" })}\n`);
        });
        socket.on("data", (chunk: string) => {
            buffered += chunk;
            if (buffered.length > 4_096) {
                finish(undefined);
                return;
            }
            const newline = buffered.indexOf("\n");
            if (newline !== -1) {
                finish(parseHostIdentity(buffered.slice(0, newline)));
            }
        });
        socket.once("error", () => finish(undefined));
        socket.once("end", () => finish(undefined));
        socket.once("close", () => finish(undefined));
    });
}

export type HostStopResult =
    | { readonly type: "timed_out" }
    | { readonly type: "stopped" }
    | { readonly type: "accepted" }
    | { readonly type: "abandoned"; readonly message: string }
    | { readonly type: "refused"; readonly reason: StopRefusalReason; readonly message: string }
    | { readonly type: "unsupported" }
    | { readonly type: "no_answer" };

export interface HostStopOptions {
    readonly requester?: HostRequester;
    readonly targetBuildId?: string;
    readonly update?: boolean;
    // Resolve at the first answer instead of waiting for the stop to finish.
    readonly detach?: boolean;
    readonly force?: boolean;
    // Resolves timed_out when the host has not reported stopped by then.
    readonly deadlineMs?: number;
}

// Resolves once the host reports stopped, or at the first answer when detached.
// A disconnect does not cancel the stop.
export function requestHostStop(
    socketPath: string,
    identity: Pick<HostIdentity, "pid" | "started_at">,
    onWaiting: (waiting: readonly StopWaitTarget[]) => void,
    options: HostStopOptions = {},
): Promise<HostStopResult> {
    return new Promise((resolve) => {
        let socket: Socket;
        try {
            socket = createConnection(socketPath);
        } catch {
            resolve({ type: "no_answer" });
            return;
        }
        let finished = false;
        let buffered = "";
        const finish = (result: HostStopResult): void => {
            if (finished) return;
            finished = true;
            clearTimeout(deadline);
            if (overall !== undefined) clearTimeout(overall);
            socket.destroy();
            resolve(result);
        };
        // Only the first answer has a deadline; a host that is waiting on turns may take minutes.
        const deadline = setTimeout(() => finish({ type: "no_answer" }), 1_000);
        const overall = options.deadlineMs === undefined
            ? undefined
            : setTimeout(() => finish({ type: "timed_out" }), options.deadlineMs);
        socket.setEncoding("utf8");
        socket.once("connect", () => {
            socket.write(`${JSON.stringify({
                type: "stop_host",
                pid: identity.pid,
                started_at: identity.started_at,
                ...(options.targetBuildId === undefined
                    ? {}
                    : { target_build_id: options.targetBuildId }),
                ...(options.force === true ? { force: true } : {}),
                ...(options.update === true ? { update: true } : {}),
                ...(options.requester === undefined ? {} : { requester: options.requester }),
            })}\n`);
        });
        socket.on("data", (chunk: string) => {
            clearTimeout(deadline);
            buffered += chunk;
            if (buffered.length > 65_536) {
                finish({ type: "no_answer" });
                return;
            }
            let newline = buffered.indexOf("\n");
            while (newline !== -1) {
                const line = buffered.slice(0, newline);
                buffered = buffered.slice(newline + 1);
                const outcome = parseStopHostLine(line, onWaiting, options.detach === true);
                if (outcome !== undefined) {
                    finish(outcome);
                    return;
                }
                newline = buffered.indexOf("\n");
            }
        });
        socket.once("error", () => finish({ type: "no_answer" }));
        socket.once("end", () => finish({ type: "no_answer" }));
        socket.once("close", () => finish({ type: "no_answer" }));
    });
}

const STOP_REFUSAL_REASONS = new Set<string>([
    "identity_mismatch",
    "unavailable",
    "stop_pending",
    "target_unavailable",
]);

function parseStopHostLine(
    source: string,
    onWaiting: (waiting: readonly StopWaitTarget[]) => void,
    detached: boolean,
): HostStopResult | undefined {
    const response = parseJsonObject(source);
    if (response?.type === "stop_host_waiting" && Array.isArray(response.waiting_on)) {
        onWaiting(response.waiting_on as readonly StopWaitTarget[]);
        return detached ? { type: "accepted" } : undefined;
    }
    if (response?.type === "stop_host_stopped") return { type: "stopped" };
    if (response?.type === "stop_host_abandoned" && typeof response.message === "string") {
        return { type: "abandoned", message: response.message };
    }
    if (
        response?.type === "stop_host_refused"
        && typeof response.reason === "string"
        && STOP_REFUSAL_REASONS.has(response.reason)
        && typeof response.message === "string"
    ) {
        return {
            type: "refused",
            reason: response.reason as StopRefusalReason,
            message: response.message,
        };
    }
    if (response?.type === "protocol_error") return { type: "unsupported" };
    return undefined;
}

function parseHostIdentity(source: string): HostIdentity | undefined {
    const response = parseJsonObject(source);
    if (
        response?.type !== "host_identity"
        || !Number.isInteger(response.pid)
        || (response.pid as number) <= 0
        || typeof response.started_at !== "string"
        || Number.isNaN(Date.parse(response.started_at))
        || (response.worker_generation !== undefined
            && !isPositiveSafeInteger(response.worker_generation))
    ) {
        return undefined;
    }
    const capabilities = parseHostCapabilities(response.capabilities);
    return {
        pid: response.pid as number,
        started_at: response.started_at,
        ...(Number.isSafeInteger(response.protocol_version)
            && (response.protocol_version as number) > 0
            ? { protocol_version: response.protocol_version as number }
            : {}),
        ...(Number.isSafeInteger(
                response.minimum_compatible_protocol_version,
            )
            && (response.minimum_compatible_protocol_version as number) > 0
            && Number.isSafeInteger(response.protocol_version)
            && (response.minimum_compatible_protocol_version as number)
                <= (response.protocol_version as number)
            ? {
                minimum_compatible_protocol_version:
                    response.minimum_compatible_protocol_version as number,
            }
            : {}),
        ...(typeof response.build_id === "string"
            && response.build_id.length > 0
            ? { build_id: response.build_id }
            : {}),
        ...(capabilities === undefined ? {} : { capabilities }),
        role: response.role === "worker" ? "worker" : "host",
        ...(typeof response.worker_id === "string"
            && response.worker_id.length > 0
            ? { worker_id: response.worker_id }
            : {}),
        ...(isPositiveSafeInteger(response.worker_generation)
            ? { worker_generation: response.worker_generation }
            : {}),
        ...(isNonNegativeSafeInteger(response.worker_index)
            ? { worker_index: response.worker_index }
            : {}),
        ...(isNonNegativeSafeInteger(response.worker_count)
            ? { worker_count: response.worker_count }
            : {}),
        ...(isNonNegativeSafeInteger(response.workers_ready)
            ? { workers_ready: response.workers_ready }
            : {}),
    };
}

export function parseJsonObject(source: string): Record<string, unknown> | undefined {
    let value: unknown;
    try {
        value = JSON.parse(source);
    } catch {
        return undefined;
    }
    return typeof value === "object" && value !== null && !Array.isArray(value)
        ? value as Record<string, unknown>
        : undefined;
}
