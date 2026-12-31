import { useCallback, useRef } from "react";

import { useRouter } from "../pages/router.tsx";
import type { ProjectSummary } from "../protocol/projects.ts";
import { useWorkbench } from "../workbench/context.tsx";
import { openProject, openProjectRow } from "./open.ts";
import type { ProjectRowLookup } from "./threadRows.ts";

export interface ProjectOpeners {
    readonly openRow: (project: ProjectSummary) => void;
    readonly openCreated: (project: ProjectSummary, agentId: string) => void;
}

// The openers keep one identity, so a memoized project row does not redraw on every layout change.
export function useProjectOpeners(rows: ProjectRowLookup): ProjectOpeners {
    const workbench = useWorkbench();
    const router = useRouter();
    const context = useRef({ rows, layout: workbench.layout });
    context.current = { rows, layout: workbench.layout };
    const { dispatch } = workbench;
    const { navigate } = router;
    const openRow = useCallback((project: ProjectSummary) => {
        const host = { layout: context.current.layout, dispatch, navigate };
        openProjectRow(host, project, context.current.rows);
    }, [dispatch, navigate]);
    const openCreated = useCallback((project: ProjectSummary, agentId: string) => {
        openProject({ layout: context.current.layout, dispatch }, project, context.current.rows);
        navigate({ kind: "session", agentId, title: project.title });
    }, [dispatch, navigate]);
    return { openRow, openCreated };
}
