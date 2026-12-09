import { useEffect, useState } from "react";

import { parseProjectRoots, type ProjectFileRoot } from "../protocol/projects.ts";

const NO_ROOTS: readonly ProjectFileRoot[] = [];

export interface ProjectRootsState {
    readonly roots: readonly ProjectFileRoot[];
    // False until the reply lands, so a caller can wait instead of guessing a root.
    readonly loaded: boolean;
}

interface RootsState extends ProjectRootsState {
    readonly projectId: string | undefined;
}

const INITIAL: RootsState = { projectId: undefined, roots: NO_ROOTS, loaded: true };

// Re-reads when the project or its folder list changes. The extension decides whether the
// project's own files folder has anything to show.
export function useProjectRoots(projectId: string | undefined, signature: string): ProjectRootsState {
    const [state, setState] = useState<RootsState>(INITIAL);
    useEffect(() => {
        const bridge = window.veraDesktop;
        if (projectId === undefined || bridge?.projects === undefined) {
            setState({ projectId, roots: NO_ROOTS, loaded: true });
            return;
        }
        setState({ projectId, roots: NO_ROOTS, loaded: false });
        let active = true;
        void bridge.projects("list-roots", { project_id: projectId }).then((reply) => {
            if (!active) return;
            const parsed = reply.ok ? parseProjectRoots(reply.value) : undefined;
            setState({ projectId, roots: parsed?.roots ?? NO_ROOTS, loaded: true });
        }).catch(() => {
            if (active) setState({ projectId, roots: NO_ROOTS, loaded: true });
        });
        return () => { active = false; };
    }, [projectId, signature]);
    return state.projectId === projectId
        ? state
        : { roots: NO_ROOTS, loaded: projectId === undefined };
}
