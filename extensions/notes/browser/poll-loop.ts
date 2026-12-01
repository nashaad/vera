import { NotesOfflineError } from "./api.ts";
import { subscribeReconnect } from "./reconnect-events.ts";

export type PollRequest = <T>(request: () => Promise<T>) => Promise<T>;

export interface PollLoopOptions {
    readonly poll: (request: PollRequest) => Promise<void>;
    readonly isSaving: () => boolean;
    readonly isVisible: () => boolean;
    readonly subscribeVisibility: (callback: () => void) => () => void;
    readonly now?: () => number;
    readonly setTimer?: (callback: () => void, milliseconds: number) => ReturnType<typeof setTimeout>;
    readonly clearTimer?: (timer: ReturnType<typeof setTimeout>) => void;
    readonly onError?: (error: unknown) => void;
}

const POLL_INTERVAL_MS = 1000;
const RECONNECT_COALESCE_MS = 50;

class PollCancelled extends Error {}

export class PollLoop {
    private readonly now: () => number;
    private readonly setTimer: NonNullable<PollLoopOptions["setTimer"]>;
    private readonly clearTimer: NonNullable<PollLoopOptions["clearTimer"]>;
    private timer: ReturnType<typeof setTimeout> | undefined;
    private unsubscribe: (() => void) | undefined;
    private unsubscribeReconnect: (() => void) | undefined;
    private active = false;
    private polling = false;
    private nextPoll = 0;
    private retryDelay = POLL_INTERVAL_MS;
    private offline = false;
    private retryOnSettlement = false;
    private retryNotBefore = 0;
    private reconnectNotBefore = 0;
    private generation = 0;
    private readonly requests: number[] = [];
    private budgetWait: { timer: ReturnType<typeof setTimeout>; resume: () => void } | undefined;
    private readonly reconnect = () => {
        if (!this.active || !this.options.isVisible()) return;
        if (this.polling && this.retryOnSettlement) return;
        if (!this.polling && !this.offline) return;
        const now = this.now();
        const retryAt = Math.max(now, this.reconnectNotBefore);
        if (retryAt === now) this.reconnectNotBefore = now + RECONNECT_COALESCE_MS;
        if (this.polling) {
            this.retryOnSettlement = true;
            this.retryNotBefore = retryAt;
            return;
        }
        this.nextPoll = Math.min(this.nextPoll, retryAt);
        this.cancelTimer();
        this.schedule();
    };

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
        this.unsubscribeReconnect = subscribeReconnect(this.reconnect);
        this.schedule();
    }

    stop(): void {
        if (!this.active) return;
        this.active = false;
        this.generation++;
        this.retryDelay = POLL_INTERVAL_MS;
        this.offline = false;
        this.retryOnSettlement = false;
        this.retryNotBefore = 0;
        this.reconnectNotBefore = 0;
        this.unsubscribeReconnect?.();
        this.unsubscribeReconnect = undefined;
        this.nextPoll = 0;
        this.cancelTimer();
        this.cancelBudgetWait();
        this.unsubscribe?.();
        this.unsubscribe = undefined;
    }

    visibilityChanged(): void {
        this.cancelTimer();
        if (!this.options.isVisible()) this.cancelBudgetWait();
        this.reconnect();
        this.schedule();
    }

    private cancelTimer(): void {
        if (this.timer === undefined) return;
        this.clearTimer(this.timer);
        this.timer = undefined;
    }

    private cancelBudgetWait(): void {
        if (this.budgetWait === undefined) return;
        this.clearTimer(this.budgetWait.timer);
        const resume = this.budgetWait.resume;
        this.budgetWait = undefined;
        resume();
    }

    private async request<T>(generation: number, send: () => Promise<T>): Promise<T> {
        while (this.active && generation === this.generation && this.options.isVisible() && !this.options.isSaving()) {
            const now = this.now();
            while (this.requests.length > 0 && this.requests[0]! <= now - POLL_INTERVAL_MS) this.requests.shift();
            if (this.requests.length < 2) {
                this.requests.push(now);
                return send();
            }
            await new Promise<void>((resolve) => {
                const timer = this.setTimer(() => {
                    this.budgetWait = undefined;
                    resolve();
                }, this.requests[0]! + POLL_INTERVAL_MS - now);
                this.budgetWait = { timer, resume: resolve };
            });
        }
        throw new PollCancelled();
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
        const generation = this.generation;
        this.nextPoll = this.now() + POLL_INTERVAL_MS;
        try {
            await this.options.poll(send => this.request(generation, send));
            if (generation === this.generation) {
                this.offline = false;
                this.retryDelay = POLL_INTERVAL_MS;
            }
        } catch (error) {
            if (generation === this.generation && !(error instanceof PollCancelled)) {
                if (error instanceof NotesOfflineError) {
                    this.offline = true;
                    this.nextPoll = this.now() + this.retryDelay;
                    this.retryDelay = Math.min(this.retryDelay * 2, 5_000);
                } else {
                    this.offline = false;
                    this.retryDelay = POLL_INTERVAL_MS;
                }
                if (this.active) {
                    try {
                        this.options.onError?.(error);
                    } catch {}
                }
            }
        } finally {
            this.polling = false;
            const retry = generation === this.generation && this.retryOnSettlement && this.offline && this.options.isVisible();
            this.retryOnSettlement = false;
            this.nextPoll = retry ? Math.max(this.now(), this.retryNotBefore) : Math.max(this.nextPoll, this.now() + POLL_INTERVAL_MS);
            this.retryNotBefore = 0;
            this.schedule();
        }
    }
}
