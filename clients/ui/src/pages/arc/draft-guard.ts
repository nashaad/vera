export interface ArcDraftGuard {
    isDirty(): boolean;
    isSaving(): boolean;
    discard(): void;
}

const guards = new Set<ArcDraftGuard>();
const listeners = new Set<() => void>();

export function subscribeArcDraft(listener: () => void): () => void {
    listeners.add(listener);
    return () => listeners.delete(listener);
}

export function notifyArcDraft(): void {
    for (const listener of listeners) listener();
}

export function registerArcDraft(guard: ArcDraftGuard): () => void {
    guards.add(guard);
    notifyArcDraft();
    return () => {
        if (!guards.delete(guard)) return;
        notifyArcDraft();
    };
}

export function arcDraftIsDirty(): boolean {
    return [...guards].some((guard) => guard.isDirty());
}

export function arcDraftIsSaving(): boolean {
    return [...guards].some((guard) => guard.isSaving());
}

export function guardArcUnload(event: BeforeUnloadEvent): boolean {
    if (!arcDraftIsDirty()) return false;
    event.preventDefault();
    event.returnValue = "";
    return true;
}

export function discardArcDraft(): boolean {
    if (arcDraftIsSaving()) return false;
    for (const guard of guards) guard.discard();
    notifyArcDraft();
    return true;
}
