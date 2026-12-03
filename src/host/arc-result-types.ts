import type { ArcOperationResults } from "../../packages/arc/src/operations.ts";
import type { Page, RecentTaskSession, TaskSession } from "../../packages/arc/src/types.ts";

export interface HostArcTaskSession extends TaskSession {
    title: string | null;
}

export interface HostArcRecentTaskSession extends RecentTaskSession {
    workspace: string | null;
}

export interface HostArcOperationResults extends Omit<ArcOperationResults, "list_task_sessions" | "get_recent_task_session"> {
    list_task_sessions: Page<HostArcTaskSession>;
    get_recent_task_session: HostArcRecentTaskSession | null;
}
