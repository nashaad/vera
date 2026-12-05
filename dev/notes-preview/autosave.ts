interface Clock {
    now(): number;
    setTimeout(callback: () => void, delay: number): ReturnType<typeof setTimeout>;
    clearTimeout(timer: ReturnType<typeof setTimeout>): void;
}

const clock: Clock = {
    now: () => Date.now(),
    setTimeout: (callback, delay) => setTimeout(callback, delay),
    clearTimeout: timer => clearTimeout(timer),
};

export class AutosaveScheduler {
    private enabled = false;
    private blocked = false;
    private dirty = false;
    private changes = 0;
    private attempted = 0;
    private firstChange?: number;
    private lastChange?: number;
    private timer?: ReturnType<typeof setTimeout>;

    constructor(private readonly save: () => void, private readonly time: Clock = clock) {}

    update(enabled: boolean, blocked: boolean, dirty: boolean): void {
        this.enabled = enabled;
        this.blocked = blocked;
        this.dirty = dirty;
        this.schedule();
    }

    changed(dirty: boolean): void {
        this.changes++;
        this.dirty = dirty;
        if (dirty) {
            const now = this.time.now();
            this.firstChange ??= now;
            this.lastChange = now;
        } else {
            this.firstChange = undefined;
            this.lastChange = undefined;
        }
        this.schedule();
    }

    saving(): void {
        this.attempted = this.changes;
        this.firstChange = undefined;
        this.lastChange = undefined;
        this.cancel();
    }

    dispose(): void {
        this.cancel();
    }

    private cancel(): void {
        if (this.timer !== undefined) this.time.clearTimeout(this.timer);
        this.timer = undefined;
    }

    private schedule(): void {
        this.cancel();
        if (!this.dirty) {
            this.firstChange = undefined;
            this.lastChange = undefined;
            return;
        }
        if (!this.enabled || this.blocked || this.changes === this.attempted) return;
        const now = this.time.now();
        this.firstChange ??= now;
        this.lastChange ??= now;
        const deadline = Math.min(this.lastChange + 800, this.firstChange + 5000);
        this.timer = this.time.setTimeout(() => {
            this.timer = undefined;
            this.save();
        }, Math.max(0, deadline - now));
    }
}
