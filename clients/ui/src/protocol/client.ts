import { isBackgroundTaskResponse, type BackgroundTaskRequest, type BackgroundTaskResponse } from "./backgroundTaskFacts.ts";

// The renderer keeps its own narrow projection of the wire shapes it reads, so
// the shared UI never imports host source at runtime or for typechecking.
export interface HostIdentityFacts {
    readonly pid: number;
    readonly protocol_version: number;
    readonly build_id?: string | null;
    readonly capabilities?: readonly string[];
    readonly approval_default?: string;
}

export interface AgentListFacts {
    readonly agents: readonly unknown[];
    readonly next_cursor?: string;
    readonly total?: number;
    readonly unavailable_workers?: readonly string[];
    readonly unavailable_worker_reasons?: readonly { readonly id: string; readonly reason: string }[];
}

export type WorkRowStatus = "idle" | "working" | "waiting" | "completed" | "other";

export interface WorkRowFacts {
    readonly name?: string;
    readonly workspace?: string;
    readonly status?: WorkRowStatus;
    readonly updated_at?: number;
    readonly live?: boolean;
    readonly chat?: boolean;
    readonly turn_started_at?: number;
    readonly waiting_started_at?: number;
    readonly last_tool?: { readonly name: string; readonly at: number };
    readonly branch?: string;
    readonly context?: { readonly used: number; readonly window?: number };
}

export interface ListAgentsOptions {
    readonly query?: string;
    readonly limit?: number;
    readonly order?: "id" | "recent";
    readonly cursor?: string;
    readonly live?: boolean;
    readonly include?: readonly ("usage" | "context" | "failure" | "model")[];
}

const MAX_FRAME_BYTES = 1_048_576;
const RESPONSE_TIMEOUT_MS = 5_000;

interface Pending {
    readonly expected: string;
    readonly promise: Promise<unknown>;
    readonly resolve: (value: unknown) => void;
    readonly reject: (error: Error) => void;
    readonly timer: ReturnType<typeof setTimeout> | undefined;
}

interface Deferred {
    readonly promise: Promise<unknown>;
    readonly resolve: (value: unknown) => void;
    readonly reject: (error: Error) => void;
}

function deferred(): Deferred {
    let resolve: (value: unknown) => void = () => {};
    let reject: (error: Error) => void = () => {};
    const promise = new Promise<unknown>((res, rej) => {
        resolve = res;
        reject = rej;
    });
    return { promise, resolve, reject };
}

export class HostProtocolClient {
    private readonly pending = new Map<string, Pending>();
    private backgroundRequestId = 0;
    private buffered = "";
    private failed: Error | undefined;
    private workRowsBusy = false;
    private readonly queuedWorkRows: Array<() => void> = [];
    private listAgentsBusy = false;
    private readonly queuedListAgents: Array<() => void> = [];

    constructor(private readonly sendFrame: (text: string) => void) {}

    hostIdentity(): Promise<HostIdentityFacts> {
        return this.request<HostIdentityFacts>(
            { type: "host_identity", include_approval_default: true },
            "host_identity",
            isHostIdentity,
            "host_identity",
            null,
        ).then((identity) => {
            const mode = identity.approval_default;
            if (typeof mode === "string" && /^[a-z0-9][a-z0-9_-]*$/.test(mode)) return identity;
            return { ...identity, approval_default: undefined };
        });
    }

    pollAgents(options: ListAgentsOptions = {}): Promise<AgentListFacts> | undefined {
        if (this.listAgentsBusy) return undefined;
        return this.listAgents(options);
    }

    // One page, most recently updated first. The host reports the whole listing's size as total.
    listAgents(options: ListAgentsOptions = {}): Promise<AgentListFacts> {
        return new Promise((resolve, reject) => {
            const start = (): void => {
                this.listAgentsBusy = true;
                const { limit = 50, order, cursor, query, live, include } = options;
                void this.request<AgentListFacts>(
                    {
                        type: "list_agents",
                        limit,
                        ...(query === undefined ? {} : { query }),
                        ...(order === undefined ? {} : { order }),
                        ...(cursor === undefined ? {} : { cursor }),
                        ...(live === undefined ? {} : { live }),
                        ...(include === undefined ? {} : { include }),
                    },
                    "agent_list",
                    isAgentList,
                ).then(resolve, reject).then(() => {
                    this.listAgentsBusy = false;
                    this.queuedListAgents.shift()?.();
                });
            };
            if (this.listAgentsBusy) this.queuedListAgents.push(start);
            else start();
        });
    }

    backgroundCommands(request: BackgroundTaskRequest): Promise<BackgroundTaskResponse> {
        const requestId = String(++this.backgroundRequestId);
        return this.request<BackgroundTaskResponse>(
            { type: "background_commands", request_id: requestId, request },
            "background_commands_result", isBackgroundTaskResponse, `${"background_commands_result"}:${requestId}`,
        );
    }

    getWorkRows(sessionIds: readonly string[], signal?: AbortSignal): Promise<{ readonly sessions: Readonly<Record<string, WorkRowFacts>> }> {
        const ids = [...sessionIds];
        return new Promise((resolve, reject) => {
            if (signal?.aborted === true) {
                reject(new Error("Work details request cancelled."));
                return;
            }
            const cancel = (): void => {
                const index = this.queuedWorkRows.indexOf(start);
                if (index === -1) return;
                this.queuedWorkRows.splice(index, 1);
                reject(new Error("Work details request cancelled."));
            };
            const start = (): void => {
                signal?.removeEventListener("abort", cancel);
                this.workRowsBusy = true;
                void this.request<{ readonly sessions: Readonly<Record<string, WorkRowFacts>> }>(
                    { type: "get_work_rows", session_ids: ids }, "work_rows", isWorkRows,
                ).then(resolve, reject).then(() => {
                    this.workRowsBusy = false;
                    this.queuedWorkRows.shift()?.();
                });
            };
            if (this.workRowsBusy) {
                this.queuedWorkRows.push(start);
                signal?.addEventListener("abort", cancel, { once: true });
            } else start();
        });
    }

    feed(chunk: string): void {
        if (this.failed !== undefined) return;
        this.buffered += chunk;
        for (;;) {
            const newline = this.buffered.indexOf("\n");
            if (newline === -1) {
                if (this.buffered.length > MAX_FRAME_BYTES) {
                    this.fail(new Error("The host sent a frame larger than this client accepts."));
                }
                return;
            }
            const line = this.buffered.slice(0, newline);
            this.buffered = this.buffered.slice(newline + 1);
            if (line.trim().length > 0) this.dispatch(line);
        }
    }

    failAll(reason: string): void {
        this.fail(new Error(reason));
    }

    private request<T>(
        payload: { readonly type: string; readonly [key: string]: unknown },
        expected: string,
        validate: (value: unknown) => value is T,
        pendingKey: string = expected,
        timeout: number | null = RESPONSE_TIMEOUT_MS,
    ): Promise<T> {
        if (this.failed !== undefined) return Promise.reject(this.failed);
        const existing = this.pending.get(pendingKey);
        if (existing !== undefined) return existing.promise as Promise<T>;
        const slot = deferred();
        const timer = timeout === null ? undefined : setTimeout(() => {
            this.pending.delete(pendingKey);
            slot.reject(new Error(`The host did not answer ${expected} in time.`));
        }, timeout);
        const promise = slot.promise.then((value) => {
            if (!validate(value)) {
                throw new Error(`The host returned an invalid ${expected} response.`);
            }
            return value;
        });
        this.pending.set(pendingKey, {
            expected,
            promise,
            resolve: slot.resolve,
            reject: slot.reject,
            timer,
        });
        this.sendFrame(`${JSON.stringify(payload)}\n`);
        return promise;
    }

    private dispatch(line: string): void {
        let value: unknown;
        try {
            value = JSON.parse(line);
        } catch {
            this.fail(new Error("The host sent a frame that is not JSON."));
            return;
        }
        const type = (value as { type?: unknown } | null)?.type;
        if (typeof type !== "string") return;
        const requestId = (value as { request_id?: unknown } | null)?.request_id;
        const keyed = typeof requestId === "string" ? `${type}:${requestId}` : type;
        const key = this.pending.has(keyed) ? keyed : type;
        const pending = this.pending.get(key);
        if (pending === undefined) return;
        clearTimeout(pending.timer);
        this.pending.delete(key);
        pending.resolve(value);
    }

    private fail(error: Error): void {
        if (this.failed !== undefined) return;
        this.failed = error;
        for (const pending of this.pending.values()) {
            clearTimeout(pending.timer);
            pending.reject(error);
        }
        this.pending.clear();
    }
}

function isHostIdentity(value: unknown): value is HostIdentityFacts {
    if (typeof value !== "object" || value === null) return false;
    const identity = value as Record<string, unknown>;
    return identity.type === "host_identity"
        && typeof identity.pid === "number"
        && Number.isSafeInteger(identity.pid)
        && typeof identity.protocol_version === "number"
        && (identity.capabilities === undefined
            || (Array.isArray(identity.capabilities)
                && identity.capabilities.every((entry) => typeof entry === "string")));
}

function isWorkRows(value: unknown): value is { readonly sessions: Readonly<Record<string, WorkRowFacts>> } {
    if (typeof value !== "object" || value === null) return false;
    const response = value as Record<string, unknown>;
    if (response.type !== "work_rows" || typeof response.sessions !== "object"
        || response.sessions === null || Array.isArray(response.sessions)) return false;
    return Object.values(response.sessions).every((value) => {
        if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
        const row = value as Record<string, unknown>;
        const tool = row.last_tool as Record<string, unknown> | null | undefined;
        const context = row.context as Record<string, unknown> | null | undefined;
        return (row.name === undefined || typeof row.name === "string")
            && (row.workspace === undefined || typeof row.workspace === "string")
            && (row.status === undefined || row.status === "idle" || row.status === "working"
                || row.status === "waiting" || row.status === "completed" || row.status === "other")
            && (row.updated_at === undefined || typeof row.updated_at === "number")
            && (row.live === undefined || typeof row.live === "boolean")
            && (row.chat === undefined || typeof row.chat === "boolean")
            && (row.turn_started_at === undefined || typeof row.turn_started_at === "number")
            && (row.waiting_started_at === undefined || typeof row.waiting_started_at === "number")
            && (row.branch === undefined || typeof row.branch === "string")
            && (tool === undefined || (tool !== null && typeof tool === "object"
                && typeof tool.name === "string" && typeof tool.at === "number"))
            && (context === undefined || (context !== null && typeof context === "object"
                && typeof context.used === "number" && (context.window === undefined || typeof context.window === "number")));
    });
}

function isAgentList(value: unknown): value is AgentListFacts {
    if (typeof value !== "object" || value === null) return false;
    const list = value as Record<string, unknown>;
    return list.type === "agent_list"
        && Array.isArray(list.agents)
        && (list.total === undefined
            || (typeof list.total === "number" && Number.isSafeInteger(list.total)))
        && (list.next_cursor === undefined || typeof list.next_cursor === "string")
        && (list.unavailable_workers === undefined
            || (Array.isArray(list.unavailable_workers)
                && list.unavailable_workers.every((worker) => typeof worker === "string")))
        && (list.unavailable_worker_reasons === undefined
            || (Array.isArray(list.unavailable_worker_reasons)
                && list.unavailable_worker_reasons.every((entry) =>
                    typeof entry === "object" && entry !== null && !Array.isArray(entry)
                    && typeof entry.id === "string" && entry.id.length > 0
                    && typeof entry.reason === "string" && entry.reason.length > 0)));
}

// A page with more rows behind it and no total has no honest count.
export function sessionCount(list: AgentListFacts): number | undefined {
    if (list.total !== undefined) return list.total;
    return list.next_cursor === undefined ? list.agents.length : undefined;
}
