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

export interface EditEnterContext {
    readonly shift: boolean;
    readonly composing: boolean;
    readonly ready: boolean;
}

// "passthrough" leaves Enter to the textarea for a new line; "none" swallows it when the edit cannot be submitted.
export type EditEnterAction = "passthrough" | "submit" | "none";

export function editEnterAction(context: EditEnterContext): EditEnterAction {
    if (context.composing || context.shift) return "passthrough";
    return context.ready ? "submit" : "none";
}
