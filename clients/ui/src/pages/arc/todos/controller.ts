import type { ArcTaskSummary, TodoInput, TodoStatus } from "../../../../../../packages/arc/src/types.ts";
import { ARC_TASK_LIST_MAX_ITEMS, ARC_TASK_LIST_PAGE_SIZE } from "../../../state/frameBudget.ts";
import { TaskPageList, type TaskPageListSnapshot } from "../task/paged-list.ts";
import type { ArcTodosPageSource } from "../types.ts";

export interface TodoPageSnapshot {
    readonly open: TaskPageListSnapshot<ArcTaskSummary>;
    readonly done: TaskPageListSnapshot<ArcTaskSummary>;
    readonly doneOpen: boolean;
    readonly busy: ReadonlySet<string>;
    readonly saving: boolean;
    readonly uncertain: boolean;
    readonly refreshing: boolean;
    readonly feedback: string | null;
    readonly error: string | null;
}

function errorMessage(error: unknown): string {
    return error instanceof Error ? error.message : String(error);
}

export class TodoPageController {
    readonly open: TaskPageList<ArcTaskSummary>;
    readonly done: TaskPageList<ArcTaskSummary>;
    private readonly listeners = new Set<() => void>();
    private readonly busy = new Set<string>();
    private doneOpen = false;
    private saving = false;
    private uncertain = false;
    private refreshing = false;
    private feedback: string | null = null;
    private error: string | null = null;
    private disposed = false;
    private state: TodoPageSnapshot;

    constructor(private readonly source: ArcTodosPageSource) {
        const list = (status: TodoStatus): TaskPageList<ArcTaskSummary> => new TaskPageList(
            (cursor, limit) => source.listTodos({ status, cursor, limit }),
            ARC_TASK_LIST_PAGE_SIZE,
            ARC_TASK_LIST_MAX_ITEMS,
            (row) => row.id,
        );
        this.open = list("ready");
        this.done = list("done");
        this.state = this.current();
        this.open.subscribe(() => this.publish());
        this.done.subscribe(() => this.publish());
    }

    snapshot = (): TodoPageSnapshot => this.state;

    subscribe = (listener: () => void): (() => void) => {
        this.listeners.add(listener);
        return () => {
            this.listeners.delete(listener);
        };
    };

    async start(): Promise<void> {
        if (!this.disposed) await this.open.load();
    }

    async reconnect(): Promise<void> {
        if (this.disposed) return;
        if (!this.uncertain) this.error = null;
        this.publish();
        await Promise.all([this.open.refresh(), ...(this.doneOpen ? [this.done.refresh()] : [])]);
    }

    async reload(): Promise<void> {
        if (this.disposed || this.uncertain || this.refreshing) return;
        await Promise.all([this.open.reload(), ...(this.doneOpen ? [this.done.reload()] : [])]);
    }

    setDoneOpen(open: boolean): void {
        if (this.disposed || open === this.doneOpen) return;
        this.doneOpen = open;
        this.publish();
        if (open && this.done.snapshot().status === "unknown") void this.done.load();
    }

    async toggle(row: ArcTaskSummary, checked: boolean): Promise<void> {
        await this.update(row, { status: checked ? "done" : "ready" });
    }

    async update(row: ArcTaskSummary, patch: Partial<TodoInput>): Promise<boolean> {
        if (this.disposed || this.busy.has(row.id)) return false;
        this.busy.add(row.id);
        if (!this.uncertain) this.error = null;
        this.publish();
        try {
            const updated = await this.source.updateTodo(row.id, patch);
            if (!this.disposed) this.apply(updated);
            return !this.disposed;
        } catch (error) {
            if (!this.disposed && !this.uncertain) this.error = `Could not update todo: ${errorMessage(error)}`;
            return false;
        } finally {
            if (!this.disposed) {
                this.busy.delete(row.id);
                this.publish();
            }
        }
    }

    async add(title: string): Promise<boolean> {
        const value = title.trim();
        if (this.disposed || this.saving || this.uncertain || this.refreshing || !value) return false;
        this.saving = true;
        this.error = null;
        this.feedback = null;
        this.publish();
        try {
            const created = await this.source.createTodo({ title: value });
            if (this.disposed) return false;
            this.apply(created);
            return true;
        } catch (error) {
            if (!this.disposed) {
                const code = typeof error === "object" && error !== null && "code" in error ? error.code : null;
                const unknown = typeof error === "object" && error !== null && "outcomeUnknown" in error && error.outcomeUnknown === true;
                this.uncertain = unknown || typeof code !== "string" || !["invalid_request", "not_found", "conflict", "too_large", "unavailable"].includes(code);
                this.error = this.uncertain ? "The todo may have been added. Refresh before adding another todo." : `Could not create todo: ${errorMessage(error)}`;
            }
            return false;
        } finally {
            if (!this.disposed) {
                this.saving = false;
                this.publish();
            }
        }
    }

    nameFailedAdd(title: string): void {
        if (this.error !== null) {
            this.error = `${this.error} Title not confirmed: ${title.trim()}`;
            this.publish();
        }
    }

    clearAddError(): void {
        if (!this.uncertain && this.error !== null) {
            this.error = null;
            this.publish();
        }
    }

    async refreshAfterUnknown(): Promise<void> {
        if (this.disposed || !this.uncertain || this.refreshing) return;
        this.refreshing = true;
        this.feedback = "Refreshing todos...";
        this.publish();
        await this.open.refresh();
        if (this.disposed) return;
        this.refreshing = false;
        if (this.open.snapshot().status === "ready") {
            this.uncertain = false;
            this.error = null;
            this.feedback = "Todos refreshed. Check the list before adding again.";
        } else {
            this.feedback = "Could not refresh todos. Try again before adding.";
        }
        this.publish();
    }

    dispose(): void {
        this.disposed = true;
        this.open.dispose();
        this.done.dispose();
        this.listeners.clear();
    }

    private apply(row: ArcTaskSummary): void {
        if (row.status === "done") {
            this.open.remove(row.id);
            this.done.upsert(row);
        } else {
            this.done.remove(row.id);
            this.open.upsert(row);
        }
    }

    private current(): TodoPageSnapshot {
        return {
            open: this.open.snapshot(),
            done: this.done.snapshot(),
            doneOpen: this.doneOpen,
            busy: new Set(this.busy),
            saving: this.saving,
            uncertain: this.uncertain,
            refreshing: this.refreshing,
            feedback: this.feedback,
            error: this.error,
        };
    }

    private publish(): void {
        if (this.disposed) return;
        this.state = this.current();
        for (const listener of this.listeners) listener();
    }
}
