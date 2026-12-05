import { useCallback, useRef, useSyncExternalStore, type Dispatch, type MutableRefObject, type SetStateAction } from "react";

export class ComposerDraftState {
    private readonly values = new Map<string, unknown>();
    private readonly listeners = new Set<() => void>();
    private discarded = false;

    readonly subscribe = (listener: () => void): (() => void) => {
        if (this.discarded) return () => {};
        this.listeners.add(listener);
        return () => { this.listeners.delete(listener); };
    };

    get<T>(key: string, initial: T): T {
        return this.values.has(key) ? this.values.get(key) as T : initial;
    }

    set<T>(key: string, next: SetStateAction<T>, initial: T): void {
        if (this.discarded) return;
        const previous = this.get(key, initial);
        const value = typeof next === "function" ? (next as (current: T) => T)(previous) : next;
        if (Object.is(previous, value)) return;
        this.values.set(key, value);
        for (const listener of [...this.listeners]) listener();
    }

    ref<T>(key: string, initial: T): MutableRefObject<T> {
        const existing = this.values.get(key) as MutableRefObject<T> | undefined;
        if (existing !== undefined) return existing;
        const value = { current: initial };
        if (!this.discarded) this.values.set(key, value);
        return value;
    }

    discard(): void {
        this.discarded = true;
        this.values.clear();
        for (const listener of [...this.listeners]) listener();
        this.listeners.clear();
    }
}

const drafts = new Map<string, { readonly agentId: string; readonly state: ComposerDraftState }>();

export function composerDraft(tabId: string, agentId: string): ComposerDraftState {
    const existing = drafts.get(tabId);
    if (existing?.agentId === agentId) return existing.state;
    existing?.state.discard();
    const state = new ComposerDraftState();
    drafts.set(tabId, { agentId, state });
    return state;
}

export function discardComposerDraft(tabId: string): void {
    drafts.get(tabId)?.state.discard();
    drafts.delete(tabId);
}

export function useComposerDraftValue<T>(state: ComposerDraftState, key: string, initial: T): [T, Dispatch<SetStateAction<T>>] {
    const initialRef = useRef(initial);
    const read = useCallback(() => state.get(key, initialRef.current), [state, key]);
    const value = useSyncExternalStore(state.subscribe, read, read);
    const set = useCallback<Dispatch<SetStateAction<T>>>((next) => state.set(key, next, initialRef.current), [state, key]);
    return [value, set];
}
