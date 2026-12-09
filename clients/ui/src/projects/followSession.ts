import { useActiveSession, useSessionForAgent } from "../session/activeSession.ts";
import { useFollowedProjectThread, useProjectView } from "./selection.ts";

// Project panes read the selected thread, the coordinator when no thread is selected, and the page's own session elsewhere.
export function useProjectSession() {
    const active = useActiveSession();
    const view = useProjectView();
    const followed = useFollowedProjectThread();
    const thread = useSessionForAgent(followed?.threadId);
    const coordinator = useSessionForAgent(view?.coordinatorId);
    if (view === undefined) return active;
    return thread ?? coordinator ?? active;
}
