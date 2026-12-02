export type HostStartCancellationResult = "none" | "stopped" | "started";

export class HostStartCancellation {
    private readonly controller = new AbortController();
    private cleanup: (() => Promise<HostStartCancellationResult>) | undefined;
    private cancelled: Promise<HostStartCancellationResult> | undefined;

    get signal(): AbortSignal {
        return this.controller.signal;
    }

    register(cleanup: () => Promise<HostStartCancellationResult>): () => void {
        this.signal.throwIfAborted();
        if (this.cleanup !== undefined) throw new Error("A host start is already tracked.");
        this.cleanup = cleanup;
        return () => {
            if (this.cleanup === cleanup) this.cleanup = undefined;
        };
    }

    cancel(reason: Error): Promise<HostStartCancellationResult> {
        if (this.cancelled !== undefined) return this.cancelled;
        this.controller.abort(reason);
        const cleanup = this.cleanup;
        this.cancelled = cleanup === undefined
            ? Promise.resolve("none")
            : Promise.resolve().then(cleanup);
        return this.cancelled;
    }
}
