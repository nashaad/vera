export interface QuitFrame {
    readonly id: string;
    notify(): Promise<void>;
}

export interface QuitBarrierOptions {
    readonly frames: () => readonly QuitFrame[];
    readonly waitForIdle: (owners: ReadonlySet<string>, signal: AbortSignal) => Promise<void>;
    readonly setTimer?: typeof setTimeout;
    readonly clearTimer?: typeof clearTimeout;
}

interface Attempt {
    readonly controller: AbortController;
    readonly timer: ReturnType<typeof setTimeout>;
}

const QUIT_WAIT_MS = 500;

export class QuitBarrier {
    private readonly options: QuitBarrierOptions;
    private readonly setTimer: typeof setTimeout;
    private readonly clearTimer: typeof clearTimeout;
    private attempt: Attempt | undefined;
    private completing = false;

    constructor(options: QuitBarrierOptions) {
        this.options = options;
        this.setTimer = options.setTimer ?? setTimeout;
        this.clearTimer = options.clearTimer ?? clearTimeout;
    }

    begin(preflight: () => Promise<boolean>, finish: () => void): boolean {
        if (this.completing) {
            this.completing = false;
            return false;
        }
        if (this.attempt !== undefined) {
            this.cancel(this.attempt);
            return false;
        }
        const frames = this.options.frames();
        if (frames.length === 0) return false;
        const controller = new AbortController();
        const attempt: Attempt = {
            controller,
            timer: this.setTimer(() => this.complete(attempt, finish), QUIT_WAIT_MS),
        };
        this.attempt = attempt;
        void this.wait(attempt, frames, preflight, finish);
        return true;
    }

    private async wait(attempt: Attempt, frames: readonly QuitFrame[], preflight: () => Promise<boolean>, finish: () => void): Promise<void> {
        try {
            const approved = await preflight();
            if (this.attempt !== attempt) return;
            if (!approved) {
                this.cancel(attempt);
                return;
            }
            await Promise.allSettled(frames.map(frame => frame.notify()));
            if (this.attempt !== attempt) return;
            await this.options.waitForIdle(new Set(frames.map(frame => frame.id)), attempt.controller.signal);
            this.complete(attempt, finish);
        } catch {
            this.complete(attempt, finish);
        }
    }

    private complete(attempt: Attempt, finish: () => void): void {
        if (this.attempt !== attempt) return;
        this.cancel(attempt);
        this.completing = true;
        finish();
    }

    private cancel(attempt: Attempt): void {
        if (this.attempt !== attempt) return;
        this.attempt = undefined;
        this.clearTimer(attempt.timer);
        attempt.controller.abort();
    }
}
