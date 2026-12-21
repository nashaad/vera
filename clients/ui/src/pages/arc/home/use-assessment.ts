import { useSyncExternalStore } from "react";

import type { ArcAssessResult, DesktopBridge } from "../../../protocol/bridge.ts";

export interface AssessmentState {
    readonly running: boolean;
    readonly error: string | null;
    // True from a cancel the user asked for until the next run.
    readonly cancelled: boolean;
}

const IDLE: AssessmentState = { running: false, error: null, cancelled: false };

// Kept outside the page so a run that is going on survives leaving Home and coming back.
let state = IDLE;
let cancelAsked = false;
const listeners = new Set<() => void>();

function publish(next: AssessmentState): void {
    state = next;
    for (const listener of listeners) listener();
}

function subscribe(listener: () => void): () => void {
    listeners.add(listener);
    return () => {
        listeners.delete(listener);
    };
}

function readState(): AssessmentState {
    return state;
}

async function settle(bridge: DesktopBridge, noteIds: readonly string[]): Promise<ArcAssessResult> {
    try {
        return await bridge.assessArc(noteIds);
    } catch (cause) {
        return { ok: false, message: cause instanceof Error ? cause.message : "The assessment failed." };
    }
}

export async function runAssessment(bridge: DesktopBridge, noteIds: readonly string[]): Promise<void> {
    if (state.running) return;
    cancelAsked = false;
    publish({ ...IDLE, running: true });
    const result = await settle(bridge, noteIds);
    if (result.ok) publish(IDLE);
    else if (cancelAsked) publish({ ...IDLE, cancelled: true });
    else publish({ ...IDLE, error: result.message });
}

export function cancelAssessment(bridge: DesktopBridge): void {
    cancelAsked = true;
    bridge.cancelArcAssessment();
}

export function useAssessment(): AssessmentState {
    return useSyncExternalStore(subscribe, readState, readState);
}

// Tests start each case from an idle store.
export function resetAssessmentForTests(): void {
    state = IDLE;
    cancelAsked = false;
}
