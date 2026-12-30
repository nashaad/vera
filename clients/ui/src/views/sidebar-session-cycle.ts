export interface SidebarSessionCycleTarget {
    readonly key: string;
    readonly open: () => void;
    readonly isCurrent: () => boolean;
}

interface SidebarSessionCycleSource {
    readonly getTargets: () => readonly SidebarSessionCycleTarget[];
}

let activeSource: SidebarSessionCycleSource | undefined;

export function registerSidebarSessionCycle(source: SidebarSessionCycleSource): () => void {
    activeSource = source;
    return () => {
        if (activeSource === source) activeSource = undefined;
    };
}

// Steps through visible sidebar items (projects and root sessions) in display order, wrapping at both ends.
export function cycleSidebarSession(direction: -1 | 1): boolean {
    const source = activeSource;
    if (source === undefined) return false;
    const targets = source.getTargets();
    if (targets.length === 0) return false;
    const index = targets.findIndex((target) => target.isCurrent());
    const nextIndex = index === -1
        ? (direction === 1 ? 0 : targets.length - 1)
        : (index + direction + targets.length) % targets.length;
    const target = targets[nextIndex];
    if (target === undefined) return false;
    target.open();
    return true;
}
