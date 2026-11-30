import { ARC_PAGE_BACK_LIMIT, ARC_PAGE_REQUEST_TIMEOUT_MS } from "../../state/frameBudget.ts";
import type { ArcTaskCreateSource } from "./create-source.ts";
import { windowArcRequestBudget, type ArcRequestBudget } from "./request-budget.ts";

const PROJECT_PAGE_SIZE = 50;
const PROJECT_CURSOR_LIMIT = 2_048;
const PROJECT_NAME_LIMIT = 500;

function validProjectName(name: unknown): name is string {
    if (typeof name !== "string" || !name.trim()) {
        return false;
    }
    let length = 0;
    for (const _character of name) {
        length++;
        if (length > PROJECT_NAME_LIMIT) {
            return false;
        }
    }
    return true;
}

export interface ArcProjectPickerChoice {
    key: number;
    name: string;
}

export interface ProjectPickerState {
    projects: ArcProjectPickerChoice[];
    cursor: string | null;
    nextCursor: string | null;
    backCount: number;
    loading: boolean;
    error: string | null;
}

export interface ProjectPickerClock {
    setTimeout(callback: () => void, milliseconds: number): unknown;
    clearTimeout(handle: unknown): void;
}

interface ProjectPickerOptions {
    source: Pick<ArcTaskCreateSource, "listProjects">;
    budget?: ArcRequestBudget;
    clock?: ProjectPickerClock;
    timeoutMs?: number;
}

interface Request {
    abort: AbortController;
    timer: unknown | null;
}

export class ProjectPickerController {
    private readonly source: ProjectPickerOptions["source"];
    private readonly budget: ArcRequestBudget;
    private readonly clock: ProjectPickerClock;
    private readonly timeoutMs: number;
    private readonly listeners = new Set<() => void>();
    private back: (string | null)[] = [];
    private active: Request | null = null;
    private running = false;
    private state: ProjectPickerState = {
        projects: [],
        cursor: null,
        nextCursor: null,
        backCount: 0,
        loading: false,
        error: null,
    };

    constructor(options: ProjectPickerOptions) {
        this.source = options.source;
        this.budget = options.budget ?? windowArcRequestBudget;
        this.clock = options.clock ?? {
            setTimeout: (callback, milliseconds) => globalThis.setTimeout(callback, milliseconds),
            clearTimeout: (handle) => globalThis.clearTimeout(handle as ReturnType<typeof setTimeout>),
        };
        this.timeoutMs = options.timeoutMs ?? ARC_PAGE_REQUEST_TIMEOUT_MS;
    }

    getState = (): ProjectPickerState => this.state;

    subscribe = (listener: () => void): (() => void) => {
        this.listeners.add(listener);
        return () => this.listeners.delete(listener);
    };

    start(): void {
        if (this.running) return;
        this.running = true;
        this.load(this.state.cursor);
    }

    stop(): void {
        this.running = false;
        this.cancel();
        this.update({ loading: false });
    }

    next(): void {
        if (!this.running || this.state.loading || this.state.nextCursor === null) return;
        this.back.push(this.state.cursor);
        if (this.back.length > ARC_PAGE_BACK_LIMIT) {
            this.back.splice(1, 1);
        }
        this.load(this.state.nextCursor);
    }

    previous(): void {
        if (!this.running || this.state.loading || this.back.length === 0) return;
        const cursor = this.back.pop()!;
        this.load(cursor);
    }

    retry(): void {
        if (!this.running || this.state.loading) return;
        this.load(this.state.cursor);
    }

    private update(patch: Partial<ProjectPickerState>): void {
        this.state = { ...this.state, ...patch };
        for (const listener of this.listeners) listener();
    }

    private cancel(): void {
        const request = this.active;
        this.active = null;
        if (!request) return;
        request.abort.abort();
        if (request.timer !== null) this.clock.clearTimeout(request.timer);
    }

    private load(cursor: string | null): void {
        this.cancel();
        const request: Request = { abort: new AbortController(), timer: null };
        this.active = request;
        this.update({
            cursor,
            projects: [],
            nextCursor: null,
            backCount: this.back.length,
            loading: true,
            error: null,
        });
        void this.run(request, cursor);
    }

    private async run(request: Request, cursor: string | null): Promise<void> {
        try {
            const lease = await this.budget.acquire(request.abort.signal);
            if (this.active !== request || request.abort.signal.aborted) {
                lease.release();
                return;
            }
            request.timer = this.clock.setTimeout(() => {
                if (this.active !== request) return;
                this.active = null;
                request.abort.abort();
                request.timer = null;
                this.update({ loading: false, error: "Projects are unavailable. Retry." });
            }, this.timeoutMs);
            try {
                const response = await this.source.listProjects({ limit: PROJECT_PAGE_SIZE, cursor });
                if (this.active !== request) return;
                if (!response.ok) throw new Error(response.message);
                const page = response.result;
                if (!page || !Array.isArray(page.items) || page.items.length > PROJECT_PAGE_SIZE
                    || !(page.nextCursor === null || (typeof page.nextCursor === "string"
                        && page.nextCursor.length > 0 && page.nextCursor.length <= PROJECT_CURSOR_LIMIT))
                    || page.items.some((item) => !item || !Number.isSafeInteger(item.key) || item.key <= 0
                        || !validProjectName(item.name))
                    || new Set(page.items.map((item) => item.key)).size !== page.items.length) {
                    throw new Error("Invalid project page");
                }
                this.update({
                    projects: page.items.map(({ key, name }) => ({ key, name })),
                    nextCursor: page.nextCursor,
                    loading: false,
                });
            } finally {
                lease.release();
            }
        } catch {
            if (this.active === request) this.update({ loading: false, error: "Projects are unavailable. Retry." });
        } finally {
            if (request.timer !== null) this.clock.clearTimeout(request.timer);
            if (this.active === request) this.active = null;
        }
    }
}
