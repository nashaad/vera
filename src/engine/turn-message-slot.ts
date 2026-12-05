import type { InboundCommandRouter } from "./inbound-command-router.ts";

export interface TurnMessage {
    readonly text: string;
    readonly transcript: string;
}

export interface TurnMessageState {
    recorder?: (text: string, afterMessageId: string | null) => Promise<void>;
    slot?: {
        readonly signal: AbortSignal;
        readonly step: AbortController;
        readonly stepSignal: AbortSignal;
        message?: TurnMessage;
        interrupt?: {
            readonly controller: AbortController;
            readonly signal: AbortSignal;
            readonly timer?: ReturnType<typeof setTimeout>;
            taken: boolean;
        };
    };
}

export class TurnMessageInterruptedError extends Error {
    constructor() {
        super("The current step was interrupted.");
        this.name = "TurnMessageInterruptedError";
    }
}

export const TURN_MESSAGE_STATE = Symbol("turnMessageState");

export function openTurnMessageSlot(router: InboundCommandRouter, signal: AbortSignal): void {
    const step = new AbortController();
    router[TURN_MESSAGE_STATE].slot = {
        signal,
        step,
        stepSignal: AbortSignal.any([signal, step.signal]),
    };
}

export function turnStepSignal(router: InboundCommandRouter): AbortSignal {
    const slot = router[TURN_MESSAGE_STATE].slot;
    if (slot === undefined) throw new Error("No turn is active");
    return slot.stepSignal;
}

export function offerTurnMessage(router: InboundCommandRouter, message: TurnMessage): boolean {
    const state = router[TURN_MESSAGE_STATE];
    const slot = state.slot;
    if (
        slot === undefined
        || state.recorder === undefined
        || slot.signal.aborted
        || slot.message !== undefined
        || slot.interrupt !== undefined
    ) {
        return false;
    }
    slot.message = { ...message };
    return true;
}

export function offerInterruptingTurnMessage(
    router: InboundCommandRouter,
    message: TurnMessage,
    deadlineAt: number,
): boolean {
    const state = router[TURN_MESSAGE_STATE];
    const slot = state.slot;
    if (
        slot === undefined
        || slot.signal.aborted
        || slot.interrupt !== undefined
        || !Number.isFinite(deadlineAt)
        || deadlineAt - Date.now() > 2_147_483_647
    ) {
        return false;
    }
    const controller = new AbortController();
    const remaining = deadlineAt - Date.now();
    const expire = () => controller.abort(new Error("Closing deadline expired"));
    const timer = remaining <= 0
        ? undefined
        : setTimeout(expire, remaining);
    if (remaining <= 0) expire();
    if (state.recorder === undefined) delete slot.message;
    else slot.message = { ...message };
    slot.interrupt = {
        controller,
        signal: AbortSignal.any([slot.signal, controller.signal]),
        ...(timer === undefined ? {} : { timer }),
        taken: false,
    };
    slot.step.abort(new TurnMessageInterruptedError());
    return true;
}

export function hasInterruptingTurnMessage(router: InboundCommandRouter): boolean {
    const slot = router[TURN_MESSAGE_STATE].slot;
    return slot !== undefined && !slot.signal.aborted
        && slot.interrupt !== undefined && !slot.interrupt.taken;
}

export function takeInterruptingTurnMessage(
    router: InboundCommandRouter,
): { readonly message: TurnMessage; readonly signal: AbortSignal } | undefined {
    const slot = router[TURN_MESSAGE_STATE].slot;
    if (!hasInterruptingTurnMessage(router) || slot?.interrupt === undefined) return undefined;
    const message = slot.message;
    delete slot.message;
    slot.interrupt.taken = true;
    return message === undefined ? undefined : { message, signal: slot.interrupt.signal };
}

export function setTurnMessageAnchorRecorder(
    router: InboundCommandRouter,
    recorder: (text: string, afterMessageId: string | null) => Promise<void>,
): void {
    router[TURN_MESSAGE_STATE].recorder = recorder;
}

export async function recordTurnMessage(
    router: InboundCommandRouter,
    text: string,
    afterMessageId?: string | null,
): Promise<void> {
    const recorder = router[TURN_MESSAGE_STATE].recorder;
    if (recorder !== undefined) await recorder(text, afterMessageId ?? null);
}

export function takeTurnMessage(router: InboundCommandRouter): TurnMessage | undefined {
    const slot = router[TURN_MESSAGE_STATE].slot;
    if (slot === undefined || slot.signal.aborted || slot.interrupt !== undefined) return undefined;
    const message = slot.message;
    delete slot.message;
    return message;
}

export function closeTurnMessageSlot(router: InboundCommandRouter): void {
    clearTimeout(router[TURN_MESSAGE_STATE].slot?.interrupt?.timer);
    delete router[TURN_MESSAGE_STATE].slot;
}
