import { ARC_PAGE_MAX_OUTSTANDING, ARC_PAGE_MAX_WAITING } from "../../state/frameBudget.ts";

export interface ArcRequestLease {
    release(): void;
}

interface WaitingRequest {
    signal: AbortSignal;
    resolve(lease: ArcRequestLease): void;
    reject(error: Error): void;
    onAbort(): void;
}

export class ArcRequestBusyError extends Error {
    constructor() {
        super("Too many requests are waiting. Try again.");
        this.name = "ArcRequestBusyError";
    }
}

function cancellationError(): Error {
    const error = new Error("Request cancelled.");
    error.name = "AbortError";
    return error;
}

export class ArcRequestBudget {
    private active = 0;
    private readonly waiting = new Set<WaitingRequest>();

    tryAcquire(): ArcRequestLease | null {
        if (this.active >= ARC_PAGE_MAX_OUTSTANDING || this.waiting.size > 0) {
            return null;
        }
        return this.createLease();
    }

    acquire(signal: AbortSignal): Promise<ArcRequestLease> {
        if (signal.aborted) {
            return Promise.reject(cancellationError());
        }
        const lease = this.tryAcquire();
        if (lease !== null) {
            return Promise.resolve(lease);
        }
        if (this.waiting.size >= ARC_PAGE_MAX_WAITING) {
            return Promise.reject(new ArcRequestBusyError());
        }
        return new Promise<ArcRequestLease>((resolve, reject) => {
            const waiting: WaitingRequest = {
                signal,
                resolve,
                reject,
                onAbort: () => {
                    if (!this.waiting.delete(waiting)) return;
                    signal.removeEventListener("abort", waiting.onAbort);
                    reject(cancellationError());
                },
            };
            this.waiting.add(waiting);
            signal.addEventListener("abort", waiting.onAbort, { once: true });
            if (signal.aborted) waiting.onAbort();
        });
    }

    private createLease(): ArcRequestLease {
        this.active++;
        let released = false;
        return {
            release: () => {
                if (released) return;
                released = true;
                this.active--;
                this.drain();
            },
        };
    }

    private drain(): void {
        while (this.active < ARC_PAGE_MAX_OUTSTANDING && this.waiting.size > 0) {
            const waiting = this.waiting.values().next().value as WaitingRequest;
            this.waiting.delete(waiting);
            waiting.signal.removeEventListener("abort", waiting.onAbort);
            if (waiting.signal.aborted) {
                waiting.reject(cancellationError());
            } else {
                waiting.resolve(this.createLease());
            }
        }
    }
}

export const windowArcRequestBudget = new ArcRequestBudget();
