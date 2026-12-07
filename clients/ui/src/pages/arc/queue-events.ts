export const QUEUE_CHANGED = "arc-queue-changed";

export interface QueueChange {
    membershipTaskId?: string;
}

export function notifyQueueChanged(membershipTaskId?: string): void {
    document.dispatchEvent(new CustomEvent<QueueChange>(QUEUE_CHANGED, { detail: { membershipTaskId } }));
}
