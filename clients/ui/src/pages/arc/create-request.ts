import type { DesktopArcResult } from "../../protocol/bridge.ts";
import { ARC_PAGE_REQUEST_TIMEOUT_MS } from "../../state/frameBudget.ts";
import { windowArcRequestBudget, type ArcRequestBudget } from "./request-budget.ts";

export type ArcCreateFailure = Extract<DesktopArcResult<"create_task">, { ok: false }>;
export type ArcCreateResult<Result> = { readonly ok: true; readonly result: Result } | ArcCreateFailure;
export type ArcCreatePhase = "idle" | "waiting" | "sending" | "uncertain" | "complete";

export interface ArcCreateState {
    readonly phase: ArcCreatePhase;
    readonly message: string | null;
    readonly refreshing?: boolean;
}

export interface ArcCreateClock {
    setTimeout(callback: () => void, milliseconds: number): unknown;
    clearTimeout(handle: unknown): void;
}

export interface ArcCreateRequestOptions<Input, Result> {
    readonly kind: "task" | "project";
    readonly send: (input: Input) => Promise<ArcCreateResult<Result>>;
    readonly validResult: (result: Result) => boolean;
    readonly onCreated: (result: Result) => void;
    readonly budget?: ArcRequestBudget;
    readonly clock?: ArcCreateClock;
}

interface ActiveCreate {
    readonly abort: AbortController;
    started: boolean;
    timeout: unknown | null;
}

interface ArcRefreshState {
    readonly loading: boolean;
    readonly error: unknown | null;
}

interface ArcRefreshController<State extends ArcRefreshState> {
    getState(): State;
    subscribe(listener: () => void): () => void;
    refreshNow(): void;
}

export function refreshArcForCreate<State extends ArcRefreshState>(
    controller: ArcRefreshController<State>,
    describe: (state: State) => string,
    signal: AbortSignal,
): Promise<string> {
    return new Promise((resolve, reject) => {
        let started = false;
        let finished = false;
        let unsubscribe = () => {};
        const finish = (error?: unknown, message?: string) => {
            if (finished) return;
            finished = true;
            unsubscribe();
            signal.removeEventListener("abort", cancelled);
            if (error) reject(error);
            else resolve(message ?? "Refresh complete. Check the list.");
        };
        const cancelled = () => finish(new Error("Refresh cancelled."));
        const check = () => {
            const state = controller.getState();
            if (state.loading) {
                started = true;
            } else if (started) {
                if (state.error) finish(state.error);
                else {
                    try { finish(undefined, describe(state)); }
                    catch (error) { finish(error); }
                }
            }
        };
        if (signal.aborted) return cancelled();
        unsubscribe = controller.subscribe(check);
        signal.addEventListener("abort", cancelled, { once: true });
        try {
            controller.refreshNow();
            check();
            if (!started && !finished) finish(new Error("Refresh is not available."));
        } catch (error) {
            finish(error);
        }
    });
}

export class ArcCreateRequest<Input, Result> {
    private readonly options: ArcCreateRequestOptions<Input, Result>;
    private readonly budget: ArcRequestBudget;
    private readonly clock: ArcCreateClock;
    private readonly listeners = new Set<() => void>();
    private state: ArcCreateState = { phase: "idle", message: null };
    private active: ActiveCreate | null = null;
    private running = true;
    private refreshGeneration = 0;
    private refreshAbort: AbortController | null = null;

    constructor(options: ArcCreateRequestOptions<Input, Result>) {
        this.options = options;
        this.budget = options.budget ?? windowArcRequestBudget;
        this.clock = options.clock ?? {
            setTimeout: (callback, milliseconds) => globalThis.setTimeout(callback, milliseconds),
            clearTimeout: (handle) => globalThis.clearTimeout(handle as ReturnType<typeof setTimeout>),
        };
    }

    getState(): ArcCreateState {
        return this.state;
    }

    subscribe(listener: () => void): () => void {
        this.listeners.add(listener);
        return () => this.listeners.delete(listener);
    }

    start(): void {
        this.running = true;
    }

    stop(): void {
        this.running = false;
        this.refreshGeneration++;
        const wasRefreshing = this.refreshAbort !== null;
        this.refreshAbort?.abort();
        this.refreshAbort = null;
        if (wasRefreshing && this.state.phase === "uncertain") {
            this.update({ phase: "uncertain", message: this.uncertainMessage() });
        }
        const active = this.active;
        if (active === null) {
            return;
        }
        this.active = null;
        active.abort.abort();
        if (active.timeout !== null) {
            this.clock.clearTimeout(active.timeout);
            active.timeout = null;
        }
        if (active.started) {
            this.update({ phase: "uncertain", message: this.uncertainMessage() });
        } else {
            this.update({ phase: "idle", message: null });
        }
    }

    setValidationError(message: string): void {
        if (this.state.phase === "idle") {
            this.update({ phase: "idle", message });
        }
    }

    clearError(): void {
        if (this.state.phase === "idle" && this.state.message !== null) {
            this.update({ phase: "idle", message: null });
        }
    }

    async refresh(callback: (signal: AbortSignal) => void | string | Promise<void | string>): Promise<void> {
        if (!this.running || this.state.phase !== "uncertain" || this.refreshAbort) return;
        const generation = ++this.refreshGeneration;
        const abort = new AbortController();
        this.refreshAbort = abort;
        this.update({ phase: "uncertain", message: `${this.uncertainMessage()} Refreshing...`, refreshing: true });
        try {
            const result = await callback(abort.signal);
            if (this.running && generation === this.refreshGeneration && this.state.phase === "uncertain") {
                this.update({ phase: "uncertain", message: `${this.uncertainMessage()} ${result || "Refresh requested. Check the list."}` });
            }
        } catch {
            if (this.running && generation === this.refreshGeneration && this.state.phase === "uncertain") {
                this.update({ phase: "uncertain", message: `${this.uncertainMessage()} Refresh failed. Try again.` });
            }
        } finally {
            if (generation === this.refreshGeneration) this.refreshAbort = null;
        }
    }

    submit(input: Input): void {
        if (!this.running || this.state.phase !== "idle") {
            return;
        }
        const active: ActiveCreate = { abort: new AbortController(), started: false, timeout: null };
        this.active = active;
        this.update({ phase: "waiting", message: null });
        void this.perform(active, input);
    }

    private async perform(active: ActiveCreate, input: Input): Promise<void> {
        let lease;
        try {
            lease = await this.budget.acquire(active.abort.signal);
        } catch (error) {
            if (this.active !== active) {
                return;
            }
            this.active = null;
            const message = error instanceof Error && error.message.trim()
                ? error.message
                : "Could not start the request.";
            this.update({ phase: "idle", message });
            return;
        }
        if (this.active !== active || !this.running) {
            lease.release();
            return;
        }
        this.update({ phase: "sending", message: null });
        if (this.active !== active || !this.running) {
            lease.release();
            return;
        }
        active.started = true;
        active.timeout = this.clock.setTimeout(() => {
            if (this.active !== active) {
                return;
            }
            this.active = null;
            active.timeout = null;
            this.update({ phase: "uncertain", message: this.uncertainMessage() });
        }, ARC_PAGE_REQUEST_TIMEOUT_MS);
        let reply: ArcCreateResult<Result> | undefined;
        try {
            reply = await this.options.send(input);
        } catch {
            reply = undefined;
        } finally {
            if (active.timeout !== null) {
                this.clock.clearTimeout(active.timeout);
                active.timeout = null;
            }
            lease.release();
        }
        if (this.active !== active || !this.running) {
            return;
        }
        this.active = null;
        if (reply && reply.ok === true) {
            let valid = false;
            try {
                valid = this.options.validResult(reply.result);
            } catch {
                valid = false;
            }
            if (!valid) {
                this.update({ phase: "uncertain", message: this.uncertainMessage() });
                return;
            }
            this.update({ phase: "complete", message: null });
            try {
                this.options.onCreated(reply.result);
            } catch {
                this.update({
                    phase: "uncertain",
                    message: `The ${this.options.kind} was created, but the page could not be updated.`,
                });
            }
            return;
        }
        if (!reply || reply.ok !== false || reply.code === "transport" || reply.code === "result_too_large") {
            this.update({ phase: "uncertain", message: this.uncertainMessage() });
            return;
        }
        if (reply.code === "unavailable") {
            const message = typeof reply.message === "string" && reply.message.trim()
                ? reply.message
                : "The Arc store is down.";
            this.update({ phase: "idle", message });
            return;
        }
        if (!["invalid_request", "not_found", "conflict", "too_large"].includes(reply.code)) {
            this.update({ phase: "uncertain", message: this.uncertainMessage() });
            return;
        }
        const message = typeof reply.message === "string" && reply.message.trim()
            ? reply.message
            : `Could not create the ${this.options.kind}.`;
        this.update({ phase: "idle", message });
    }

    private uncertainMessage(): string {
        return `The ${this.options.kind} may have been created.`;
    }

    private update(state: ArcCreateState): void {
        this.state = state;
        for (const listener of this.listeners) {
            listener();
        }
    }
}
