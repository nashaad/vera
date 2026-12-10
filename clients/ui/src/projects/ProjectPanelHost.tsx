import type { ReactNode } from "react";

import type { ProjectPanelRouterActions } from "./panel-router.ts";
import { useProjectPanelSnapshot, type ProjectPanelModel } from "./panel-snapshot.ts";
import { useProjectPanelCommands } from "./useProjectPanelCommands.ts";
import { useProjectPanelSurface } from "./useProjectPanelSurface.ts";

export interface ProjectPanelHostProps {
    readonly model: ProjectPanelModel;
    readonly actions: ProjectPanelRouterActions;
    // Drawn in place of the native surface when the view fails to load or crashes.
    readonly fallback: ReactNode;
}

// Holds the placeholder the native panel view sits over, and bridges the main renderer's live state
// and actions to that view. The fallback keeps the project pane filled if the view never arrives.
export function ProjectPanelHost({ model, actions, fallback }: ProjectPanelHostProps) {
    const surface = useProjectPanelSurface(model.project.id);
    useProjectPanelSnapshot(model);
    useProjectPanelCommands({
        actions,
        currentProjectId: () => model.project.id,
        currentBounds: surface.bounds,
    });
    if (surface.failed) return <>{fallback}</>;
    return <div className="project-panel project-panel-native" data-project-panel={model.panel} ref={surface.ref} />;
}
