import type { SessionWatch } from "./model.ts";

export const IMAGE_REWIND_REASON = "Prompts with images cannot be rewound.";
export const BUSY_ACTION_REASON = "Message actions wait until the turn and queued work end.";

export function messageBoundaryId(entryId: string | undefined): string | undefined {
    if (entryId === undefined || !entryId.endsWith("#0")) return undefined;
    const id = entryId.slice(0, -2);
    return id.length === 0 ? undefined : id;
}

export function messageActionsBusy(watch: SessionWatch): boolean {
    return watch.phase !== "attached" || watch.status !== "idle" || watch.queue.length > 0 || watch.requests.length > 0;
}
