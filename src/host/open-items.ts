import { randomUUID } from "node:crypto";

import type { OpenTarget } from "../open-target.ts";

export const OPEN_ITEM_WAIT_MS = 15_000;
export const OPEN_ITEM_MESSAGE_LIMIT = 300;

export type OpenItemAnswer =
    | { readonly status: "opened" }
    | { readonly status: "failed"; readonly message: string };

export type OpenItemOutcome =
    | OpenItemAnswer
    | { readonly status: "no_window" }
    | { readonly status: "no_answer" };

// One line of printable text, short enough for a terminal line or a toast.
export function plainOpenItemMessage(message: string): string {
    const plain = message.replace(/[\u0000-\u001f\u007f-\u009f]+/g, " ").trim().slice(0, OPEN_ITEM_MESSAGE_LIMIT);
    return plain === "" ? "Vera could not open the item." : plain;
}

export type DeliverOpenItem = (requestId: string, target: OpenTarget) => void;

interface WaitingRequest {
    readonly receiver: DeliverOpenItem;
    readonly settle: (outcome: OpenItemOutcome) => void;
}

// Holds the windows that receive open requests and the requests waiting for an answer.
export class OpenItems {
    private readonly receivers: DeliverOpenItem[] = [];
    private readonly waiting = new Map<string, WaitingRequest>();

    constructor(private readonly waitMs: number = OPEN_ITEM_WAIT_MS) {}

    // Returns the function that removes the receiver; requests waiting on it end with no_window.
    addReceiver(receiver: DeliverOpenItem): () => void {
        this.receivers.push(receiver);
        return () => this.removeReceiver(receiver);
    }

    open(target: OpenTarget, signal?: AbortSignal): Promise<OpenItemOutcome> {
        const receiver = this.receivers.at(-1);
        if (receiver === undefined || signal?.aborted === true) {
            return Promise.resolve({ status: "no_window" });
        }
        const requestId = randomUUID();
        return new Promise<OpenItemOutcome>((resolve) => {
            const timer = setTimeout(() => settle({ status: "no_answer" }), this.waitMs);
            const settle = (outcome: OpenItemOutcome): void => {
                clearTimeout(timer);
                signal?.removeEventListener("abort", dropped);
                this.waiting.delete(requestId);
                resolve(outcome);
            };
            const dropped = (): void => settle({ status: "no_window" });
            signal?.addEventListener("abort", dropped, { once: true });
            this.waiting.set(requestId, { receiver, settle });
            try {
                receiver(requestId, target);
            } catch {
                settle({ status: "no_window" });
            }
        });
    }

    // False when no request with this id is waiting.
    answer(requestId: string, answer: OpenItemAnswer): boolean {
        const request = this.waiting.get(requestId);
        if (request === undefined) return false;
        request.settle(answer);
        return true;
    }

    private removeReceiver(receiver: DeliverOpenItem): void {
        const index = this.receivers.indexOf(receiver);
        if (index >= 0) this.receivers.splice(index, 1);
        for (const request of [...this.waiting.values()]) {
            if (request.receiver === receiver) request.settle({ status: "no_window" });
        }
    }
}
