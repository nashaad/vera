import {
    ARC_PAGE_BACK_LIMIT,
    ARC_PAGE_POLL_MS,
    ARC_PAGE_REQUEST_TIMEOUT_MS,
} from "../../state/frameBudget.ts";
import { windowArcRequestBudget, type ArcRequestBudget, type ArcRequestLease } from "./request-budget.ts";

export interface ArcPage<Item> {
    items: Item[];
    nextCursor: string | null;
}

export interface ArcPageRequest<Query> {
    query: Query;
    cursor: string | null;
    limit: number;
    signal: AbortSignal;
}

export interface ArcPageState<Item, Query> {
    query: Query;
    cursor: string | null;
    page: ArcPage<Item> | null;
    pageCursor: string | null;
    backCount: number;
    loading: boolean;
    stale: boolean;
    error: unknown | null;
}

export interface ArcPageClock {
    setInterval(callback: () => void, milliseconds: number): unknown;
    clearInterval(handle: unknown): void;
    setTimeout(callback: () => void, milliseconds: number): unknown;
    clearTimeout(handle: unknown): void;
}

export interface ArcPageVisibility {
    // Both the page and desktop window must be visible.
    isVisible(): boolean;
    subscribe(listener: () => void): () => void;
}

export interface ArcPageControllerOptions<Item, Query> {
    query: Query;
    // The fetch promise must settle by the request deadline, including cancellation.
    fetch: (request: ArcPageRequest<Query>) => Promise<ArcPage<Item>>;
    samePage: (left: ArcPage<Item>, right: ArcPage<Item>) => boolean;
    sameError: (left: unknown, right: unknown) => boolean;
    visibility: ArcPageVisibility;
    budget?: ArcRequestBudget;
    limit?: number;
    clock?: ArcPageClock;
}

interface ActiveRequest {
    abort: AbortController;
    deadline: unknown;
    lease: ArcRequestLease | null;
    stage: "waiting" | "running";
    started: boolean;
    finished: boolean;
}

export class ArcPageController<Item, Query> {
    private readonly fetchPage: ArcPageControllerOptions<Item, Query>["fetch"];
    private readonly samePage: ArcPageControllerOptions<Item, Query>["samePage"];
    private readonly sameError: ArcPageControllerOptions<Item, Query>["sameError"];
    private readonly visibility: ArcPageVisibility;
    private readonly budget: ArcRequestBudget;
    private readonly clock: ArcPageClock;
    private readonly limit: number;
    private readonly listeners = new Set<() => void>();
    private back: (string | null)[] = [];
    private state: ArcPageState<Item, Query>;
    private active: ActiveRequest | null = null;
    private timer: unknown = null;
    private unsubscribeVisibility: (() => void) | null = null;
    private running = false;
    private disposed = false;

    constructor(options: ArcPageControllerOptions<Item, Query>) {
        this.fetchPage = options.fetch;
        this.samePage = options.samePage;
        this.sameError = options.sameError;
        this.visibility = options.visibility;
        this.budget = options.budget ?? windowArcRequestBudget;
        this.limit = Number.isFinite(options.limit)
            ? Math.min(200, Math.max(1, Math.floor(options.limit!)))
            : 50;
        this.clock = options.clock ?? {
            setInterval: (callback, milliseconds) => globalThis.setInterval(callback, milliseconds),
            clearInterval: (handle) => globalThis.clearInterval(handle as ReturnType<typeof setInterval>),
            setTimeout: (callback, milliseconds) => globalThis.setTimeout(callback, milliseconds),
            clearTimeout: (handle) => globalThis.clearTimeout(handle as ReturnType<typeof setTimeout>),
        };
        this.state = {
            query: options.query,
            cursor: null,
            page: null,
            pageCursor: null,
            backCount: 0,
            loading: false,
            stale: false,
            error: null,
        };
    }

    getState(): ArcPageState<Item, Query> {
        return this.state;
    }

    subscribe(listener: () => void): () => void {
        if (this.disposed) {
            return () => {};
        }
        this.listeners.add(listener);
        return () => this.listeners.delete(listener);
    }

    start(): void {
        if (this.disposed || this.running) {
            return;
        }
        this.running = true;
        const unsubscribe = this.visibility.subscribe(() => this.syncVisibility());
        if (!this.running || this.disposed) {
            unsubscribe();
            return;
        }
        this.unsubscribeVisibility = unsubscribe;
        this.syncVisibility();
    }

    stop(): void {
        this.running = false;
        this.unsubscribeVisibility?.();
        this.unsubscribeVisibility = null;
        this.pause();
    }

    private syncVisibility(): void {
        if (!this.running || this.disposed) {
            return;
        }
        if (!this.visibility.isVisible()) {
            this.pause();
            return;
        }
        if (this.timer === null) {
            this.timer = this.clock.setInterval(() => this.refresh(), ARC_PAGE_POLL_MS);
            this.request(this.state.cursor, undefined, this.state.page === null ? "user" : "poll");
        }
    }

    private pause(): void {
        if (this.timer !== null) {
            this.clock.clearInterval(this.timer);
            this.timer = null;
        }
        this.cancelActive();
        if (this.state.loading) {
            this.update({ loading: false });
        }
    }

    dispose(): void {
        if (this.disposed) {
            return;
        }
        this.stop();
        this.disposed = true;
        this.back = [];
        this.state = { ...this.state, page: null, pageCursor: null, backCount: 0 };
        this.listeners.clear();
    }

    setQuery(query: Query): void {
        if (this.disposed) {
            return;
        }
        this.cancelActive();
        this.back = [];
        this.update({
            query,
            cursor: null,
            page: null,
            pageCursor: null,
            backCount: 0,
            loading: false,
            stale: false,
            error: null,
        });
        if (this.timer !== null) {
            this.request(null, undefined, "user");
        }
    }

    next(): void {
        const cursor = this.state.page?.nextCursor;
        if (
            this.disposed || this.timer === null || cursor == null
            || (this.state.loading && this.active?.stage !== "waiting")
        ) {
            return;
        }
        this.cancelActive();
        const back = [...this.back, this.state.cursor];
        if (back.length > ARC_PAGE_BACK_LIMIT) {
            back.splice(1, 1);
        }
        this.request(cursor, back, "user");
    }

    previous(): void {
        if (
            this.disposed || this.timer === null || this.back.length === 0
            || (this.state.loading && this.active?.stage !== "waiting")
        ) {
            return;
        }
        this.cancelActive();
        this.request(this.back[this.back.length - 1]!, this.back.slice(0, -1), "user");
    }

    refresh(): void {
        if (this.disposed || this.timer === null || this.active) {
            return;
        }
        this.request(this.state.cursor, undefined, "poll");
    }

    refreshNow(): void {
        if (this.disposed || this.timer === null) {
            return;
        }
        this.cancelActive();
        this.request(this.state.cursor, undefined, "user");
    }

    private cancelActive(): void {
        const active = this.active;
        if (!active) {
            return;
        }
        this.active = null;
        active.abort.abort();
        if (active.stage === "running" && !active.started) {
            this.finish(active);
        }
    }

    private request(cursor: string | null, back: (string | null)[] | undefined, priority: "poll" | "user"): void {
        if (this.disposed || this.timer === null || this.active) {
            return;
        }
        const lease = this.budget.tryAcquire();
        if (lease === null && priority === "poll") {
            return;
        }
        const active: ActiveRequest = {
            abort: new AbortController(),
            deadline: null,
            lease: null,
            stage: "waiting",
            started: false,
            finished: false,
        };
        this.active = active;
        const request: ArcPageRequest<Query> = {
            query: this.state.query,
            cursor,
            limit: this.limit,
            signal: active.abort.signal,
        };
        if (priority === "user") {
            this.update({ loading: true, error: null });
        }
        if (lease !== null) {
            this.begin(active, lease, request, back);
            return;
        }
        void this.budget.acquire(active.abort.signal).then(
            (granted) => this.begin(active, granted, request, back),
            (error: unknown) => {
                if (this.active !== active) return;
                this.active = null;
                this.fail(error);
            },
        );
    }

    private begin(active: ActiveRequest, lease: ArcRequestLease, request: ArcPageRequest<Query>, back?: (string | null)[]): void {
        if (this.active !== active || active.abort.signal.aborted) {
            lease.release();
            return;
        }
        active.stage = "running";
        active.lease = lease;
        active.deadline = this.clock.setTimeout(() => {
            const current = this.active === active;
            if (current) this.active = null;
            active.abort.abort();
            this.finish(active);
            if (current) {
                this.fail(new Error(`Request timed out after ${ARC_PAGE_REQUEST_TIMEOUT_MS / 1_000} seconds. Retry.`));
            }
        }, ARC_PAGE_REQUEST_TIMEOUT_MS);
        Promise.resolve().then(() => {
            if (active.abort.signal.aborted) {
                throw new Error("Request cancelled.");
            }
            active.started = true;
            return this.fetchPage(request);
        }).then(
            (page) => {
                const current = this.active === active;
                this.finish(active);
                if (!current) return;
                this.active = null;
                this.acceptPage(page, request.cursor, back);
            },
            (error: unknown) => {
                const current = this.active === active;
                this.finish(active);
                if (!current) return;
                this.active = null;
                this.fail(error);
            },
        );
    }

    private finish(active: ActiveRequest): void {
        if (active.finished) return;
        active.finished = true;
        if (active.deadline !== null) this.clock.clearTimeout(active.deadline);
        active.lease?.release();
    }

    private acceptPage(page: ArcPage<Item>, cursor: string | null, back?: (string | null)[]): void {
        if (
            page === null
            || typeof page !== "object"
            || !Array.isArray(page.items)
            || page.items.length > this.limit
            || (page.nextCursor !== null && typeof page.nextCursor !== "string")
        ) {
            this.fail(new Error("The page response is invalid or exceeds the requested limit."));
            return;
        }
        if (back) this.back = back;
        const previous = this.state.page;
        let unchanged = previous === page;
        if (
            !unchanged
            && previous !== null
            && cursor === this.state.pageCursor
            && previous.nextCursor === page.nextCursor
        ) {
            try {
                unchanged = this.samePage(previous, page);
            } catch {
                // A failed comparison counts as a changed page.
                unchanged = false;
            }
        }
        this.update({
            cursor,
            page: unchanged ? previous : page,
            pageCursor: cursor,
            backCount: this.back.length,
            loading: false,
            stale: false,
            error: null,
        });
    }

    private fail(error: unknown): void {
        let failure = error;
        if (this.state.error !== null) {
            try {
                if (this.sameError(this.state.error, error)) {
                    failure = this.state.error;
                }
            } catch {
                failure = error;
            }
        }
        this.update({ loading: false, stale: this.state.page !== null, error: failure });
    }

    private update(patch: Partial<ArcPageState<Item, Query>>): void {
        const keys = Object.keys(patch) as (keyof ArcPageState<Item, Query>)[];
        if (keys.every((key) => Object.is(this.state[key], patch[key]))) {
            return;
        }
        this.state = { ...this.state, ...patch };
        for (const listener of this.listeners) {
            listener();
        }
    }
}
