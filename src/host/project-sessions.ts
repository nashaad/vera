export interface ProjectSessionAdded {
    readonly project_id: string;
    readonly session_id: string;
    readonly title: string;
}

export type ProjectSessionListener = (added: ProjectSessionAdded) => void;

/**
 * One publish point for "this project gained a session", fanned out to the
 * attachments on this host that asked for the event. A client that throws must
 * not keep the others from hearing it.
 */
export interface ProjectSessionHub {
    subscribe(listener: ProjectSessionListener): () => void;
    publish(added: ProjectSessionAdded): void;
}

export function createProjectSessionHub(): ProjectSessionHub {
    const listeners = new Set<ProjectSessionListener>();
    return {
        subscribe(listener) {
            listeners.add(listener);
            return () => {
                listeners.delete(listener);
            };
        },
        publish(added) {
            for (const listener of [...listeners]) {
                try {
                    listener(added);
                } catch {
                    // A listener that throws must not stop the others.
                }
            }
        },
    };
}
