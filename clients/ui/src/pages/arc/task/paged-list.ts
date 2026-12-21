import type { Page } from "../../../../../../packages/arc/src/types.ts";

export interface TaskPageListSnapshot<T> {
    items: readonly T[];
    nextCursor: string | null;
    status: "unknown" | "loading" | "ready" | "failed";
    error: string | null;
    loadingMore: boolean;
    capped: boolean;
}

export class TaskPageList<T> {
    private state: TaskPageListSnapshot<T> = {
        items: [],
        nextCursor: null,
        status: "unknown",
        error: null,
        loadingMore: false,
        capped: false,
    };
    private listeners = new Set<() => void>();
    private generation = 0;
    private disposed = false;
    private pendingKeys: Set<unknown> | undefined;

    constructor(
        private readonly fetchPage: (cursor: string | null, limit: number) => Promise<Page<T>>,
        private readonly pageSize: number,
        private readonly maxItems: number,
        private readonly keyOf: (item: T) => unknown = (item) => item,
    ) {
        if (!Number.isSafeInteger(pageSize) || pageSize <= 0 || !Number.isSafeInteger(maxItems) || maxItems <= 0) {
            throw new RangeError("pageSize and maxItems must be positive integers");
        }
    }

    snapshot(): TaskPageListSnapshot<T> {
        return this.state;
    }

    subscribe(listener: () => void): () => void {
        if (this.disposed) return () => {};
        this.listeners.add(listener);
        return () => this.listeners.delete(listener);
    }

    async load(): Promise<void> {
        if (this.disposed) return;
        const generation = ++this.generation;
        this.pendingKeys = new Set();
        this.update({ items: [], nextCursor: null, status: "loading", error: null, loadingMore: false, capped: false });
        try {
            const page = await this.fetchPage(null, Math.min(this.pageSize, this.maxItems));
            if (!this.current(generation)) return;
            const filtered = this.withoutPendingChanges(page);
            this.pendingKeys = undefined;
            this.accept(filtered, this.state.items);
        } catch (error) {
            if (!this.current(generation)) return;
            this.pendingKeys = undefined;
            this.update({ ...this.state, status: "failed", error: this.errorMessage(error) });
        }
    }

    async refresh(): Promise<void> {
        await this.load();
    }

    // Reads the rows again and keeps the ones on screen until the answer arrives.
    async reload(): Promise<void> {
        if (this.disposed || this.state.status === "loading") return;
        if (this.state.status !== "ready") return this.load();
        const generation = ++this.generation;
        const changed = new Set<unknown>();
        this.pendingKeys = changed;
        this.update({ ...this.state, loadingMore: false });
        try {
            const page = await this.fetchPage(null, Math.min(Math.max(this.pageSize, this.state.items.length), this.maxItems));
            if (!this.current(generation)) return;
            const filtered = this.withoutPendingChanges(page);
            this.pendingKeys = undefined;
            this.accept(filtered, this.state.items.filter((item) => changed.has(this.keyOf(item))), false);
        } catch (error) {
            if (!this.current(generation)) return;
            this.pendingKeys = undefined;
            this.update({ ...this.state, error: this.errorMessage(error) });
        }
    }

    async loadMore(): Promise<void> {
        if (this.disposed || this.state.status !== "ready" || this.state.loadingMore || this.state.nextCursor === null || this.state.capped) return;
        const generation = this.generation;
        const cursor = this.state.nextCursor;
        const available = this.maxItems - this.state.items.length;
        this.pendingKeys = new Set();
        this.update({ ...this.state, loadingMore: true, error: null });
        try {
            const page = await this.fetchPage(cursor, Math.min(this.pageSize, available));
            if (!this.current(generation)) return;
            const filtered = this.withoutPendingChanges(page);
            this.pendingKeys = undefined;
            this.accept(filtered, this.state.items);
        } catch (error) {
            if (!this.current(generation)) return;
            this.pendingKeys = undefined;
            this.update({ ...this.state, loadingMore: false, error: this.errorMessage(error) });
        }
    }

    upsert(item: T): void {
        if (this.disposed) return;
        const key = this.keyOf(item);
        this.recordPendingChange(key);
        const items = [...this.state.items];
        const index = items.findIndex((current) => this.keyOf(current) === key);
        if (index < 0) items.unshift(item);
        else items[index] = item;
        const truncated = items.length > this.maxItems;
        this.update({
            ...this.state,
            items: items.slice(0, this.maxItems),
            capped: this.state.capped || truncated,
            nextCursor: truncated ? null : this.state.nextCursor,
        });
    }

    remove(key: unknown): void {
        if (this.disposed) return;
        this.recordPendingChange(key);
        this.update({ ...this.state, items: this.state.items.filter((item) => this.keyOf(item) !== key) });
    }

    dispose(): void {
        this.disposed = true;
        this.generation++;
        this.pendingKeys = undefined;
        this.listeners.clear();
    }

    private recordPendingChange(key: unknown): void {
        if (this.pendingKeys === undefined) return;
        this.pendingKeys.add(key);
        if (this.pendingKeys.size <= this.maxItems * 2) return;
        this.generation++;
        this.pendingKeys = undefined;
        this.update({
            ...this.state,
            status: this.state.status === "loading" ? "failed" : this.state.status,
            loadingMore: false,
            error: "Too many changes occurred while loading. Try again.",
        });
    }

    private withoutPendingChanges(page: Page<T>): Page<T> {
        const keys = this.pendingKeys;
        if (keys === undefined || keys.size === 0) return page;
        return { ...page, items: page.items.filter((item) => !keys.has(this.keyOf(item))) };
    }

    private accept(page: Page<T>, previous: readonly T[], wasCapped = this.state.capped): void {
        const items = [...previous];
        const seen = new Set(previous.map(this.keyOf));
        let truncated = false;
        for (const item of page.items) {
            const key = this.keyOf(item);
            if (seen.has(key)) continue;
            if (items.length === this.maxItems) {
                truncated = true;
                break;
            }
            seen.add(key);
            items.push(item);
        }
        const capped = wasCapped || (items.length === this.maxItems && (truncated || page.nextCursor !== null));
        this.update({ items, nextCursor: capped ? null : page.nextCursor, status: "ready", error: null, loadingMore: false, capped });
    }

    private current(generation: number): boolean {
        return !this.disposed && generation === this.generation;
    }

    private update(state: TaskPageListSnapshot<T>): void {
        this.state = state;
        for (const listener of this.listeners) listener();
    }

    private errorMessage(error: unknown): string {
        if (error instanceof Error) return error.message;
        if (error && typeof error === "object" && "message" in error && typeof error.message === "string") {
            return error.message;
        }
        return typeof error === "string" ? error : "Try again.";
    }
}
