import { NotesOfflineError } from "./api.ts";

export interface PollLoopOptions {
    readonly poll: () => Promise<void>;
    readonly isSaving: () => boolean;
    readonly isVisible: () => boolean;
    readonly subscribeVisibility: (callback: () => void) => () => void;
    readonly now?: () => number;
    readonly setTimer?: (callback: () => void, milliseconds: number) => ReturnType<typeof setTimeout>;
    readonly clearTimer?: (timer: ReturnType<typeof setTimeout>) => void;
    readonly onError?: (error: unknown) => void;
}

const POLL_INTERVAL_MS = 1000;

export class PollLoop {
    private readonly now: () => number;
    private readonly setTimer: NonNullable<PollLoopOptions["setTimer"]>;
    private readonly clearTimer: NonNullable<PollLoopOptions["clearTimer"]>;
    private timer: ReturnType<typeof setTimeout> | undefined;
    private unsubscribe: (() => void) | undefined;
    private active = false;
    private polling = false;
    private nextPoll = 0;
    private retryDelay = POLL_INTERVAL_MS;

    constructor(private readonly options: PollLoopOptions) {
        this.now = options.now ?? (() => Date.now());
        this.setTimer = options.setTimer ?? ((callback, milliseconds) => globalThis.setTimeout(callback, milliseconds));
        this.clearTimer = options.clearTimer ?? (timer => globalThis.clearTimeout(timer));
    }

    start(): void {
        if (this.active) return;
        this.active = true;
        this.nextPoll = Math.max(this.nextPoll, this.now() + POLL_INTERVAL_MS);
        this.unsubscribe = this.options.subscribeVisibility(() => this.visibilityChanged());
        this.schedule();
    }

    stop(): void {
        if (!this.active) return;
        this.active = false;
        this.retryDelay = POLL_INTERVAL_MS;
        this.nextPoll = 0;
        this.cancelTimer();
        this.unsubscribe?.();
        this.unsubscribe = undefined;
    }

    visibilityChanged(): void {
        this.cancelTimer();
        this.schedule();
    }

    private cancelTimer(): void {
        if (this.timer === undefined) return;
        this.clearTimer(this.timer);
        this.timer = undefined;
    }

    private schedule(): void {
        if (!this.active || this.polling || this.timer !== undefined || !this.options.isVisible()) return;
        const delay = Math.max(0, this.nextPoll - this.now());
        this.timer = this.setTimer(() => {
            this.timer = undefined;
            void this.tick();
        }, delay);
    }

    private async tick(): Promise<void> {
        if (!this.active || !this.options.isVisible()) return;
        if (this.options.isSaving()) {
            this.nextPoll = this.now() + POLL_INTERVAL_MS;
            this.schedule();
            return;
        }
        this.polling = true;
        this.nextPoll = this.now() + POLL_INTERVAL_MS;
        try {
            await this.options.poll();
            this.retryDelay = POLL_INTERVAL_MS;
        } catch (error) {
            if (error instanceof NotesOfflineError) {
                this.nextPoll = this.now() + this.retryDelay;
                this.retryDelay = Math.min(this.retryDelay * 2, 30_000);
            } else {
                this.retryDelay = POLL_INTERVAL_MS;
            }
            if (this.active) {
                try {
                    this.options.onError?.(error);
                } catch {}
            }
        } finally {
            this.polling = false;
            this.nextPoll = Math.max(this.nextPoll, this.now() + POLL_INTERVAL_MS);
            this.schedule();
        }
    }
}
