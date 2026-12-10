type Listener = () => void;

const listeners = new Map<string, Set<Listener>>();

// One project's record changed on the host; every open reader of that project re-reads it.
export function notifyProjectChanged(projectId: string): void {
    const set = listeners.get(projectId);
    if (set === undefined) return;
    for (const listener of [...set]) {
        try {
            listener();
        } catch {
            // One reader failing must not stop the others.
        }
    }
}

export function subscribeProjectChanged(projectId: string, listener: Listener): () => void {
    const set = listeners.get(projectId) ?? new Set<Listener>();
    set.add(listener);
    listeners.set(projectId, set);
    return () => {
        set.delete(listener);
        if (set.size === 0 && listeners.get(projectId) === set) listeners.delete(projectId);
    };
}
