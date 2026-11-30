const MAX_REQUESTS = 4096;

export class QuitRequestTracker {
    private readonly requests = new Map<number, string | undefined>();
    private readonly listeners = new Set<() => void>();
    private overflowed = false;

    start(id: number, owner: string | undefined): void {
        if (this.requests.has(id)) return;
        if (this.requests.size >= MAX_REQUESTS) {
            this.overflowed = true;
            return;
        }
        this.requests.set(id, owner);
    }

    finish(id: number): void {
        if (!this.requests.delete(id)) return;
        for (const listener of this.listeners) listener();
    }

    waitForIdle(owners: ReadonlySet<string>, signal: AbortSignal): Promise<void> {
        const isIdle = (): boolean => {
            if (this.overflowed) return false;
            for (const owner of this.requests.values()) {
                if (owner === undefined || owners.has(owner)) return false;
            }
            return true;
        };

        if (signal.aborted || isIdle()) return Promise.resolve();
        return new Promise<void>((resolve) => {
            const complete = (): void => {
                this.listeners.delete(check);
                signal.removeEventListener("abort", complete);
                resolve();
            };
            const check = (): void => {
                if (isIdle()) complete();
            };
            this.listeners.add(check);
            signal.addEventListener("abort", complete, { once: true });
        });
    }
}
