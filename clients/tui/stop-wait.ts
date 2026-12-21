import { randomUUID } from "node:crypto";
import type { UiResponseCommand, UserQuestionUiRequestUpdate } from "../../src/engine/protocol.ts";
import type { HostStopWaitEvent } from "../../src/host/protocol.ts";
import type { CutStopWaitOutcome } from "../../src/host/stop-wait-cut-client.ts";
import type { StopWaitTarget } from "../../src/host/stop-when-idle.ts";

export type TuiStopWait =
    | { readonly kind: "stop"; readonly softUpdate?: true; readonly waitingOn: readonly StopWaitTarget[] }
    | {
        readonly kind: "update";
        readonly targetBuildId: string;
        readonly softUpdate?: true;
        readonly waitingOn: readonly StopWaitTarget[];
    };

// A restart clears the wait here; the relaunch on host_restarting is handled by the caller.
export function applyStopWaitEvent(
    current: TuiStopWait | undefined,
    event: HostStopWaitEvent | undefined,
): TuiStopWait | undefined {
    if (event === undefined) return current;
    if (event.type === "host_stop_wait") {
        if (event.kind === "stop") return { kind: "stop", ...(event.soft_update === true ? { softUpdate: true as const } : {}), waitingOn: event.waiting_on };
        if (event.target_build_id === undefined) return current;
        return {
            kind: "update",
            targetBuildId: event.target_build_id,
            ...(event.soft_update === true ? { softUpdate: true as const } : {}),
            waitingOn: event.waiting_on,
        };
    }
    if (event.type === "host_lost" || event.type === "host_restored") return current;
    return undefined;
}

// A stopped notice marks a planned stop; a new wait means the host is still running.
export function nextPlannedHostStop(
    previous: boolean | undefined,
    _wait: TuiStopWait | undefined,
    event: HostStopWaitEvent,
): boolean {
    if (event.type === "host_stop_wait") return false;
    if (event.type === "host_stop_wait_cleared" && event.reason === "stopped") {
        return true;
    }
    return previous === true;
}

export const STOP_WAIT_CARD_REQUEST_ID = "tui-local:stop-wait";
export const STOP_WAIT_WRAP_UP_NOTES_LIMIT = 2_000;
export const STOP_WAIT_KEEP_CHOICE = "keep";
export const STOP_WAIT_WRAP_UP_CHOICE = "wrap_up";
export const STOP_WAIT_STOP_CHOICE = "stop";

// Shows the card for the wait it opened for. A new wait (new kind or build) opens it again.
export interface TuiStopWaitCard {
    readonly key: string;
    readonly open: boolean;
    readonly requestId: string;
    readonly wrapUpSent?: boolean;
    readonly wrapUpPending?: boolean;
    readonly wrapUpMessage?: string;
}

export function stopWaitKey(wait: TuiStopWait): string {
    return wait.kind === "update" ? `update:${wait.targetBuildId}` : "stop";
}

export function nextStopWaitCard(
    current: TuiStopWaitCard | undefined,
    wait: TuiStopWait | undefined,
): TuiStopWaitCard | undefined {
    if (wait === undefined) return undefined;
    const key = stopWaitKey(wait);
    if (current?.key === key) return current;
    return { key, open: true, requestId: `${STOP_WAIT_CARD_REQUEST_ID}:${randomUUID()}` };
}

export function closeStopWaitCard(card: TuiStopWaitCard): TuiStopWaitCard {
    return { ...card, open: false };
}

function stopWaitCardTitle(wait: TuiStopWait): string {
    const first = wait.waitingOn[0];
    const count = wait.waitingOn.length;
    const more = count - 1;
    const action = wait.kind === "update"
        ? `Vera is updating to ${wait.targetBuildId}`
        : wait.softUpdate === true ? "Vera is updating" : "Vera is shutting down (an update, install or vera host stop asked it to)";
    const conversations = first === undefined
        ? "."
        : `, but ${count} ${count === 1 ? "conversation is" : "conversations are"} still working: ${first.name ?? first.session_id}${more > 0 ? ` and ${more} more` : ""}.`;
    const wrapUp = wait.softUpdate === true
        ? " Sessions may leave a closing note. Vera will restart automatically within 30 seconds."
        : "";
    return `${action}${conversations} Nothing new can start until it stops.${wrapUp}`;
}

export function stopWaitCardUpdate(
    wait: TuiStopWait | undefined,
    card: TuiStopWaitCard | undefined,
): UserQuestionUiRequestUpdate | undefined {
    if (wait === undefined || card === undefined || !card.open) return undefined;
    return {
        type: "ui_request",
        requestId: card.wrapUpSent
            ? `${card.requestId}:wrap-up-sent`
            : card.wrapUpMessage === undefined
            ? card.requestId
            : `${card.requestId}:wrap-up-empty`,
        seq: 0,
        request: {
            type: "user_question",
            question: stopWaitCardTitle(wait),
            allowCustom: false,
            allowNotes: wait.softUpdate !== true,
            choices: [
                ...(wait.softUpdate === true ? [] : [{
                    id: STOP_WAIT_KEEP_CHOICE,
                    label: "Keep waiting",
                    description: "It stops when they finish.",
                },
                {
                    id: STOP_WAIT_WRAP_UP_CHOICE,
                    label: card.wrapUpSent ? "Asked them to wrap up" : "Ask them to wrap up",
                    description: `${card.wrapUpMessage === undefined ? "" : `${card.wrapUpMessage}. `}${card.wrapUpSent ? "Sent. " : ""}Each one finishes its current step, says what is left, and ends its turn.`,
                }]),
                {
                    id: STOP_WAIT_STOP_CHOICE,
                    label: "Stop them now",
                    description: wait.softUpdate === true
                        ? "Skip the grace period, cancel running turns and drop queued prompts."
                        : "Cancels their running turns and drops queued prompts.",
                },
            ],
        },
    };
}

export function isStopWaitCardUpdate(update: UserQuestionUiRequestUpdate): boolean {
    return update.requestId.startsWith(`${STOP_WAIT_CARD_REQUEST_ID}:`);
}

// Only the stop choice cuts the wait. Dismissing the card leaves the wait active.
export function stopWaitCardChoice(response: UiResponseCommand): "stop" | "keep" {
    const answer = response.response;
    return answer.type === "user_question"
        && answer.outcome === "selected"
        && answer.choiceId === STOP_WAIT_STOP_CHOICE
        ? "stop"
        : "keep";
}

export function stopWaitNoticeText(wait: TuiStopWait | undefined): string | undefined {
    if (wait === undefined || wait.waitingOn.length === 0) return undefined;
    const first = wait.waitingOn[0];
    if (first === undefined) return undefined;
    const firstName = first.name ?? first.session_id;
    const more = wait.waitingOn.length - 1;
    const waiting = more === 0
        ? `waiting for ${firstName}`
        : `waiting for ${firstName} and ${more} more`;
    const head = wait.kind === "update"
        ? `Updating to ${wait.targetBuildId}`
        : wait.softUpdate === true ? "Updating" : "Stopping";
    return `${head} · ${waiting}`;
}

export interface StopNowDependencies {
    readonly cut: () => Promise<CutStopWaitOutcome>;
}

export type StopNowOutcome =
    | { readonly kind: "cut"; readonly failures: readonly { readonly sessionId: string; readonly error: string }[] }
    | { readonly kind: "no_wait" }
    | { readonly kind: "unsupported" };

// The host halts the waited sessions and drops their queued prompts. Failed cuts come back
// as data, so the notice can show what was not stopped.
export async function stopNow(dependencies: StopNowDependencies): Promise<StopNowOutcome> {
    const outcome = await dependencies.cut();
    if (outcome.type === "cut_stop_wait_refused") return { kind: "no_wait" };
    if (outcome.type === "unsupported") return { kind: "unsupported" };
    return {
        kind: "cut",
        failures: outcome.failed.map((failure) => ({
            sessionId: failure.session_id,
            error: failure.message,
        })),
    };
}
