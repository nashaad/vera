export type ProjectChangeKind = "title" | "description";

export interface ProjectChange {
    readonly project_id: string;
    readonly change: ProjectChangeKind;
}

export type ProjectChangeListener = (change: ProjectChange) => void;

/**
 * One publish point for "this project's record changed", fanned out to the
 * attachments on this host that asked for the event. A client that throws must
 * not keep the others from hearing it.
 */
export interface ProjectChangeHub {
    subscribe(listener: ProjectChangeListener): () => void;
    publish(change: ProjectChange): void;
}

export function createProjectChangeHub(): ProjectChangeHub {
    const listeners = new Set<ProjectChangeListener>();
    return {
        subscribe(listener) {
            listeners.add(listener);
            return () => {
                listeners.delete(listener);
            };
        },
        publish(change) {
            for (const listener of [...listeners]) {
                try {
                    listener(change);
                } catch {
                    // A listener that throws must not stop the others.
                }
            }
        },
    };
}

// The project extension requests that change a record, and the field each one changes.
export function projectChangeOf(name: string, payload: unknown): ProjectChange | undefined {
    const change: ProjectChangeKind | undefined = name === "set-description"
        ? "description"
        : name === "update" ? "title" : undefined;
    if (change === undefined) return undefined;
    if (typeof payload !== "object" || payload === null || Array.isArray(payload)) return undefined;
    const record = payload as { readonly project_id?: unknown; readonly id?: unknown };
    const id = typeof record.project_id === "string" ? record.project_id : record.id;
    return typeof id === "string" && id !== "" ? { project_id: id, change } : undefined;
}

// Publishes only after the request that made the change succeeded, so a refused
// set-description or rename tells no client the record changed.
export async function publishAfterRequest<T>(
    hub: ProjectChangeHub,
    name: string,
    payload: unknown,
    run: () => Promise<T>,
): Promise<T> {
    const value = await run();
    const change = projectChangeOf(name, payload);
    if (change !== undefined) hub.publish(change);
    return value;
}
