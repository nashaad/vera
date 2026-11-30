import type {
    Task,
    TaskInput,
    TaskStatus,
    TaskTransition,
} from "../../../../../../packages/arc/src/types.ts";
import type { ArcTaskPageSource } from "../types.ts";

const transitions: Record<TaskStatus, readonly TaskTransition[]> = {
    draft: ["publish", "breakdown"],
    needs_breakdown: ["publish"],
    ready: ["start", "breakdown"],
    in_progress: ["review", "done", "fail", "release", "block", "breakdown"],
    blocked: ["fail", "release", "unblock"],
    review: ["done", "fail", "release"],
    done: [],
    failed: [],
};

export function allowedTaskTransitions(status: TaskStatus): readonly TaskTransition[] {
    return transitions[status];
}

export function taskErrorMessage(error: unknown): string {
    if (error instanceof Error) return error.message;
    if (error && typeof error === "object" && "message" in error && typeof error.message === "string") {
        return error.message;
    }
    return typeof error === "string" ? error : "Try again.";
}

function isConflict(error: unknown): boolean {
    return !!error && typeof error === "object" && "code" in error && error.code === "conflict";
}

export interface TaskActionsSnapshot {
    task: Task | null;
    loading: boolean;
    busy: boolean;
    error: string | null;
    notice: string | null;
}

export class TaskActions {
    private state: TaskActionsSnapshot = {
        task: null,
        loading: false,
        busy: false,
        error: null,
        notice: null,
    };
    private listeners = new Set<() => void>();
    private generation = 0;
    private disposed = false;

    constructor(private readonly taskId: string, private readonly source: ArcTaskPageSource, initialTask?: Task) {
        if (initialTask) this.state = { ...this.state, task: initialTask };
    }

    snapshot(): TaskActionsSnapshot {
        return this.state;
    }

    subscribe(listener: () => void): () => void {
        if (this.disposed) return () => {};
        this.listeners.add(listener);
        return () => this.listeners.delete(listener);
    }

    async load(): Promise<void> {
        if (this.disposed || this.state.busy) return;
        const generation = ++this.generation;
        this.set({ ...this.state, loading: true, error: null });
        try {
            const task = await this.source.getTask(this.taskId);
            if (!this.current(generation)) return;
            this.set({ ...this.state, task, loading: false, error: task ? null : "Task not found." });
        } catch (error) {
            if (!this.current(generation)) return;
            this.set({ ...this.state, loading: false, error: `Could not load task: ${taskErrorMessage(error)}` });
        }
    }

    async update(patch: Partial<TaskInput>, baseVersion?: number): Promise<Task> {
        const task = this.state.task;
        if (!task || this.state.busy || this.disposed) throw new Error("Task is not available for editing.");
        const options = patch.body === undefined ? {} : { baseVersion: baseVersion ?? task.bodyVersion };
        return this.mutate(() => this.source.updateTask(this.taskId, patch, options), patch.body !== undefined);
    }

    async transition(transition: TaskTransition): Promise<void> {
        const task = this.state.task;
        if (!task || this.state.busy || this.disposed) return;
        if (!allowedTaskTransitions(task.status).includes(transition)) {
            this.set({ ...this.state, error: "That status transition is not available." });
            return;
        }
        try {
            await this.mutate(() => this.source.transitionTask(this.taskId, transition), false, true);
        } catch {
            return;
        }
    }

    async archive(): Promise<void> {
        if (!this.state.task || this.state.busy || this.disposed) return;
        try {
            await this.mutate(() => this.source.archiveTask(this.taskId));
        } catch {
            return;
        }
    }

    dispose(): void {
        this.disposed = true;
        this.generation++;
        this.listeners.clear();
    }

    private async mutate(action: () => Promise<Task>, bodyEdit = false, transition = false): Promise<Task> {
        const generation = ++this.generation;
        this.set({ ...this.state, busy: true, loading: false, error: null, notice: null });
        try {
            const task = await action();
            if (this.current(generation)) this.set({ ...this.state, task, busy: false });
            return task;
        } catch (error) {
            if (this.current(generation)) {
                if (transition && (isConflict(error) || (error && typeof error === "object" && "code" in error && error.code === "invalid_request"))) {
                    await this.reloadTransition(generation, error);
                } else if (isConflict(error)) {
                    const reloadError = await this.reloadConflict(generation, bodyEdit);
                    if (reloadError) throw reloadError;
                } else {
                    this.set({ ...this.state, busy: false, error: bodyEdit ? null : taskErrorMessage(error) });
                }
            }
            throw error;
        }
    }

    private async reloadTransition(generation: number, error: unknown): Promise<void> {
        const message = taskErrorMessage(error);
        const status = this.state.task?.status;
        try {
            const task = await this.source.getTask(this.taskId);
            if (!this.current(generation)) return;
            this.set({
                ...this.state,
                task,
                busy: false,
                error: message,
                notice: task ? (task.status !== status ? "The task status was refreshed." : null) : "The task could not be found.",
            });
        } catch (reloadError) {
            if (!this.current(generation)) return;
            this.set({
                ...this.state,
                busy: false,
                error: message,
                notice: `The latest task status could not be loaded: ${taskErrorMessage(reloadError)}`,
            });
        }
    }

    private async reloadConflict(generation: number, bodyEdit: boolean): Promise<Error | undefined> {
        const notice = "The task changed. The latest version was reloaded; check your changes and try again.";
        try {
            const task = await this.source.getTask(this.taskId);
            if (!this.current(generation)) return;
            if (bodyEdit && task === null) {
                this.set({ ...this.state, busy: false });
                return new Error("The task changed and could not be found.");
            }
            this.set({
                ...this.state,
                task,
                busy: false,
                notice: task ? (bodyEdit ? null : notice) : "The task changed and could not be found.",
                error: task ? null : "Task not found.",
            });
        } catch (error) {
            if (!this.current(generation)) return;
            if (bodyEdit) {
                this.set({ ...this.state, busy: false });
                return new Error(`The task changed, but the latest version could not be loaded: ${taskErrorMessage(error)}`);
            }
            this.set({
                ...this.state,
                busy: false,
                notice: "The task changed, but the latest version could not be loaded.",
                error: taskErrorMessage(error),
            });
        }
    }

    private current(generation: number): boolean {
        return !this.disposed && generation === this.generation;
    }

    private set(state: TaskActionsSnapshot): void {
        this.state = state;
        for (const listener of this.listeners) listener();
    }
}
