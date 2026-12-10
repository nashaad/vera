import { useEffect } from "react";

import { projectChanged, projectSessionAdded } from "../session/wire.ts";
import { notifyProjectChanged } from "./projectChanges.ts";
import { refreshPinnedProject, rememberEventThreadTitle, requestProjectSessionReload } from "./store.ts";

// The reload is global because the frame can arrive on any pane's watch, not only the project view's.
export function useProjectSessionEvents(): void {
    useEffect(() => {
        const bridge = window.veraDesktop;
        if (bridge === undefined) return;
        return bridge.onEvent((event) => {
            if (event.type !== "session_frame") return;
            const added = projectSessionAdded(event.text);
            if (added !== undefined) {
                rememberEventThreadTitle(added.sessionId, added.title);
                refreshPinnedProject(added.projectId);
                requestProjectSessionReload();
                return;
            }
            const changed = projectChanged(event.text);
            if (changed === undefined) return;
            notifyProjectChanged(changed.projectId);
            if (changed.change === "title") {
                refreshPinnedProject(changed.projectId);
                requestProjectSessionReload();
            }
        });
    }, []);
}
