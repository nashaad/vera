import { useEffect, useRef } from "react";

import type { ProjectPanelBounds, ProjectPanelCommand } from "./panel-protocol.ts";
import { routeProjectPanelCommand, type ProjectPanelRouterActions } from "./panel-router.ts";

// The live values a routed command needs. Bounds are the native view's window coordinates.
export interface ProjectPanelCommandHost {
    readonly actions: ProjectPanelRouterActions;
    // The project the window is showing now; undefined drops the command.
    currentProjectId(): string | undefined;
    currentBounds(): ProjectPanelBounds;
}

// Subscribes to the commands the panel sends up and routes each to the action the main renderer owns.
// A command that names a project the window has left is dropped by the router, not here.
export function useProjectPanelCommands(host: ProjectPanelCommandHost): void {
    const latest = useRef(host);
    latest.current = host;
    useEffect(() => {
        const bridge = window.veraDesktop;
        if (bridge?.onProjectPanelCommand === undefined) return undefined;
        return bridge.onProjectPanelCommand((command: ProjectPanelCommand, zoom: number) => {
            const projectId = latest.current.currentProjectId();
            if (projectId === undefined) return;
            routeProjectPanelCommand(command, {
                projectId,
                bounds: latest.current.currentBounds(),
                zoom,
                actions: latest.current.actions,
            });
        });
    }, []);
}
