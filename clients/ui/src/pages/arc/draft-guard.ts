export interface ArcDraftGuard {
    readonly tab?: string;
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

export function arcDraftIsDirty(tabs?: ReadonlySet<string>): boolean {
    return [...guards].some((guard) => (tabs === undefined || (guard.tab !== undefined && tabs.has(guard.tab))) && guard.isDirty());
}

export function arcDraftIsSaving(tabs?: ReadonlySet<string>): boolean {
    return [...guards].some((guard) => (tabs === undefined || (guard.tab !== undefined && tabs.has(guard.tab))) && guard.isSaving());
}

export function guardArcUnload(event: BeforeUnloadEvent): boolean {
    if (!arcDraftIsDirty()) return false;
    event.preventDefault();
    event.returnValue = "";
    return true;
}

export function discardArcDraft(tabs?: ReadonlySet<string>): boolean {
    if (arcDraftIsSaving(tabs)) return false;
    for (const guard of guards) {
        if (tabs === undefined || (guard.tab !== undefined && tabs.has(guard.tab))) guard.discard();
    }
    notifyArcDraft();
    return true;
}
