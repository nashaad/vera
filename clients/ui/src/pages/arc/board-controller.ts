import { ARC_BOARD_MAX_GROUPS, ARC_PAGE_POLL_MS, ARC_PAGE_REQUEST_TIMEOUT_MS } from "../../state/frameBudget.ts";
import { ArcPageController, type ArcPage, type ArcPageClock, type ArcPageRequest, type ArcPageVisibility } from "./page-controller.ts";
import { ArcRequestBudget, windowArcRequestBudget, type ArcRequestLease } from "./request-budget.ts";

export interface ArcBoardGroup<Key> {
    key: Key;
    count: number;
    label?: string | null;
}

export interface ArcBoardCountPage<Key> {
    groups: ArcBoardGroup<Key>[];
    nextCursor: string | null;
}

export interface ArcBoardColumn<Key, Item, Query> extends ArcBoardGroup<Key> {
    controller: ArcPageController<Item, Query> | null;
}

export interface ArcBoardAnchor<Key> {
    key: Key;
    index: number;
}

export interface ArcBoardState<Key, Item, Query> {
    columns: ArcBoardColumn<Key, Item, Query>[];
    nextCursor: string | null;
    anchor: ArcBoardAnchor<Key> | null;
    loaded: boolean;
    loading: boolean;
    stale: boolean;
    error: unknown | null;
}

export interface ArcBoardControllerOptions<Key, Item, Filter, Query> {
    filter: Filter;
    // Both fetch promises must settle by the request deadline, including cancellation.
    count: (request: ArcPageRequest<Filter>) => Promise<ArcBoardCountPage<Key>>;
    list: (request: ArcPageRequest<Query>) => Promise<ArcPage<Item>>;
    groupQuery: (filter: Filter, key: Key) => Query;
    samePage: (left: ArcPage<Item>, right: ArcPage<Item>) => boolean;
    sameError: (left: unknown, right: unknown) => boolean;
    visibility: ArcPageVisibility;
    clock?: ArcPageClock;
    budget?: ArcRequestBudget;
    limit?: number;
}

interface CountRequest {
    deadline: unknown;
    lease: ArcRequestLease;
    started: boolean;
    finished: boolean;
}

interface ActiveCount {
    abort: AbortController;
    request: CountRequest | null;
    poll: boolean;
}

const COUNT_SKIPPED = Symbol("count skipped");

export class ArcBoardController<Key, Item, Filter, Query> {
    private readonly options: ArcBoardControllerOptions<Key, Item, Filter, Query>;
    private readonly clock: ArcPageClock;
    private readonly budget: ArcRequestBudget;
    private readonly limit: number;
    private readonly listeners = new Set<() => void>();
    private filter: Filter;
    private visibleKeys = new Set<Key>();
    private state: ArcBoardState<Key, Item, Query> = {
        columns: [],
        nextCursor: null,
        anchor: null,
        loaded: false,
        loading: false,
        stale: false,
        error: null,
    };
    private active: ActiveCount | null = null;
    private timer: unknown = null;
    private unsubscribe: (() => void) | null = null;
    private running = false;
    private disposed = false;

    constructor(options: ArcBoardControllerOptions<Key, Item, Filter, Query>) {
        this.options = options;
        this.filter = options.filter;
        this.budget = options.budget ?? windowArcRequestBudget;
        this.limit = Number.isFinite(options.limit)
            ? Math.min(200, Math.max(1, Math.floor(options.limit!)))
            : 50;
        this.clock = options.clock ?? {
            setInterval: (callback, ms) => globalThis.setInterval(callback, ms),
            clearInterval: (handle) => globalThis.clearInterval(handle as ReturnType<typeof setInterval>),
            setTimeout: (callback, ms) => globalThis.setTimeout(callback, ms),
            clearTimeout: (handle) => globalThis.clearTimeout(handle as ReturnType<typeof setTimeout>),
        };
    }

    getState(): ArcBoardState<Key, Item, Query> {
        return this.state;
    }

    subscribe(listener: () => void): () => void {
        if (this.disposed) return () => {};
        this.listeners.add(listener);
        return () => this.listeners.delete(listener);
    }

    start(): void {
        if (this.running || this.disposed) return;
        this.running = true;
        const unsubscribe = this.options.visibility.subscribe(() => this.syncVisibility());
        if (!this.running || this.disposed) {
            unsubscribe();
            return;
        }
        this.unsubscribe = unsubscribe;
        this.syncVisibility();
    }

    stop(): void {
        this.running = false;
        this.unsubscribe?.();
        this.unsubscribe = null;
        this.pause();
        for (const column of this.state.columns) column.controller?.stop();
    }

    dispose(): void {
        if (this.disposed) return;
        this.stop();
        this.disposed = true;
        for (const column of this.state.columns) column.controller?.dispose();
        this.state = { ...this.state, columns: [], anchor: null };
        this.listeners.clear();
    }

    setFilter(filter: Filter): void {
        if (this.disposed) return;
        this.cancel();
        for (const column of this.state.columns) column.controller?.dispose();
        this.filter = filter;
        this.visibleKeys.clear();
        this.update({
            columns: [],
            nextCursor: null,
            anchor: null,
            loaded: false,
            loading: false,
            stale: false,
            error: null,
        });
        if (this.timer !== null) void this.walk(false);
    }

    setVisible(keys: readonly Key[], anchor: { key: Key } | null): void {
        if (this.disposed) return;
        this.visibleKeys = new Set(keys);
        const mapped = this.state.columns.map((column) => this.withVisibility(column));
        const columns = this.sameColumns(mapped) ? this.state.columns : mapped;
        const index = anchor === null ? -1 : columns.findIndex((column) => Object.is(column.key, anchor.key));
        const current = this.state.anchor;
        const nextAnchor = index < 0
            ? null
            : current !== null && Object.is(current.key, anchor!.key) && current.index === index
                ? current
                : { key: anchor!.key, index };
        this.update({ columns, anchor: nextAnchor });
    }

    nearEnd(): void {
        if (this.timer === null || this.state.nextCursor === null || this.state.columns.length >= ARC_BOARD_MAX_GROUPS) return;
        if (this.active && !this.active.poll) return;
        this.cancel();
        void this.walk(true);
    }

    refresh(): void {
        if (this.timer === null || this.active) return;
        void this.walk(false, true);
    }

    refreshNow(): void {
        if (this.disposed || this.timer === null) {
            return;
        }
        this.cancel();
        void this.walk(false);
        for (const column of this.state.columns) {
            column.controller?.refreshNow();
        }
    }

    private syncVisibility(): void {
        if (!this.running || this.disposed) return;
        if (!this.options.visibility.isVisible()) {
            this.pause();
            return;
        }
        if (this.timer === null) {
            for (const column of this.state.columns) column.controller?.start();
            this.timer = this.clock.setInterval(() => this.refresh(), ARC_PAGE_POLL_MS);
            void this.walk(false);
        }
    }

    private pause(): void {
        if (this.timer !== null) this.clock.clearInterval(this.timer);
        this.timer = null;
        this.cancel();
        if (this.state.loading) this.update({ loading: false });
    }

    private cancel(): void {
        const active = this.active;
        if (!active) return;
        this.active = null;
        active.abort.abort();
        if (active.request && !active.request.started) this.finishCount(active, active.request);
    }

    private async walk(append: boolean, poll = false): Promise<void> {
        if (this.active || this.timer === null || this.disposed) return;
        const active: ActiveCount = { abort: new AbortController(), request: null, poll };
        this.active = active;
        const filter = this.filter;
        const target = append ? 0 : this.state.columns.length;
        let cursor = append ? this.state.nextCursor : null;
        const groups: ArcBoardGroup<Key>[] = append
            ? this.state.columns.map(({ key, count, label }) => ({ key, count, label }))
            : [];
        const seen = new Set(groups.map((group) => group.key));
        const cursors = new Set<string>();
        const maxReads = Math.min(Math.ceil(ARC_BOARD_MAX_GROUPS / this.limit), Math.max(1, target + 1));
        let reads = 0;
        let scanned = 0;
        if (cursor !== null) cursors.add(cursor);
        if (!poll) this.update({ loading: true, error: null });
        try {
            do {
                if (reads >= maxReads || scanned >= ARC_BOARD_MAX_GROUPS) {
                    throw new Error("The count page walk exceeded its limit.");
                }
                reads++;
                const remaining = !append && target > 0 ? target - groups.length : ARC_BOARD_MAX_GROUPS - groups.length;
                const limit = Math.min(this.limit, remaining, ARC_BOARD_MAX_GROUPS - scanned);
                const page = await this.readCount(active, filter, cursor, limit);
                if (this.active !== active) return;
                if (page === COUNT_SKIPPED) {
                    this.active = null;
                    return;
                }
                if (
                    !page || !Array.isArray(page.groups) || page.groups.length > limit
                    || (page.nextCursor !== null && typeof page.nextCursor !== "string")
                    || page.groups.some((group) => !group || !Number.isSafeInteger(group.count) || group.count < 0
                        || (group.label !== undefined && group.label !== null && typeof group.label !== "string"))
                ) {
                    throw new Error("Invalid count page.");
                }
                scanned += page.groups.length;
                for (const group of page.groups) {
                    if (!seen.has(group.key)) {
                        seen.add(group.key);
                        groups.push(group);
                    }
                }
                cursor = page.nextCursor;
                if (cursor !== null) {
                    if (cursors.has(cursor)) throw new Error("Repeated count cursor.");
                    cursors.add(cursor);
                }
            } while (!append && groups.length < target && cursor !== null);
            if (this.active !== active) return;
            this.active = null;
            const old = new Map(this.state.columns.map((column) => [column.key, column]));
            const mapped = groups.map((group) => {
                const previous = old.get(group.key);
                old.delete(group.key);
                const column = previous?.count === group.count && previous.label === group.label
                    ? previous
                    : { ...group, controller: previous?.controller ?? null };
                return this.withVisibility(column);
            });
            for (const column of old.values()) {
                column.controller?.dispose();
                this.visibleKeys.delete(column.key);
            }
            const columns = this.sameColumns(mapped) ? this.state.columns : mapped;
            const anchor = this.state.anchor;
            const index = anchor === null ? -1 : columns.findIndex((column) => Object.is(column.key, anchor.key));
            const nextAnchor = index < 0
                ? null
                : anchor!.index === index ? anchor : { key: anchor!.key, index };
            this.update({
                columns,
                nextCursor: cursor,
                anchor: nextAnchor,
                loaded: true,
                loading: false,
                stale: false,
                error: null,
            });
        } catch (error) {
            if (this.active !== active) return;
            this.active = null;
            this.fail(error);
        }
    }

    private async readCount(
        active: ActiveCount,
        filter: Filter,
        cursor: string | null,
        limit: number,
    ): Promise<ArcBoardCountPage<Key> | typeof COUNT_SKIPPED> {
        const lease = active.poll ? this.budget.tryAcquire() : await this.budget.acquire(active.abort.signal);
        if (this.active !== active) {
            lease?.release();
            return COUNT_SKIPPED;
        }
        if (!lease) return COUNT_SKIPPED;
        const request: CountRequest = { lease, deadline: null, started: false, finished: false };
        active.request = request;
        return await new Promise<ArcBoardCountPage<Key>>((resolve, reject) => {
            request.deadline = this.clock.setTimeout(() => {
                active.abort.abort();
                this.finishCount(active, request);
                reject(new Error(`Request timed out after ${ARC_PAGE_REQUEST_TIMEOUT_MS / 1_000} seconds. Retry.`));
            }, ARC_PAGE_REQUEST_TIMEOUT_MS);
            Promise.resolve().then(() => {
                if (active.abort.signal.aborted) throw new Error("Request cancelled.");
                request.started = true;
                return this.options.count({ query: filter, cursor, limit, signal: active.abort.signal });
            }).then(
                (page) => {
                    this.finishCount(active, request);
                    resolve(page);
                },
                (error: unknown) => {
                    this.finishCount(active, request);
                    reject(error);
                },
            );
        });
    }

    private finishCount(active: ActiveCount, request: CountRequest): void {
        if (request.finished) return;
        request.finished = true;
        if (request.deadline !== null) this.clock.clearTimeout(request.deadline);
        if (active.request === request) active.request = null;
        request.lease.release();
    }

    private withVisibility(column: ArcBoardColumn<Key, Item, Query>): ArcBoardColumn<Key, Item, Query> {
        if (!this.visibleKeys.has(column.key)) {
            if (column.controller) {
                column.controller.dispose();
                return { ...column, controller: null };
            }
            return column;
        }
        if (column.controller) return column;
        const controller = new ArcPageController({
            query: this.options.groupQuery(this.filter, column.key),
            fetch: this.options.list,
            samePage: this.options.samePage,
            sameError: this.options.sameError,
            visibility: this.options.visibility,
            clock: this.clock,
            budget: this.budget,
        });
        if (this.running) controller.start();
        return { ...column, controller };
    }

    private sameColumns(columns: ArcBoardColumn<Key, Item, Query>[]): boolean {
        return columns.length === this.state.columns.length
            && columns.every((column, index) => column === this.state.columns[index]);
    }

    private fail(error: unknown): void {
        let same = Object.is(this.state.error, error);
        if (!same && this.state.error !== null) {
            try {
                same = this.options.sameError(this.state.error, error);
            } catch {
                same = false;
            }
        }
        this.update({ loading: false, stale: this.state.loaded, error: same ? this.state.error : error });
    }

    private update(patch: Partial<ArcBoardState<Key, Item, Query>>): void {
        if (Object.entries(patch).every(([key, value]) => Object.is(this.state[key as keyof typeof this.state], value))) return;
        this.state = { ...this.state, ...patch };
        for (const listener of this.listeners) listener();
    }
}
