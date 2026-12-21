import type { ArcOperationResults } from "../../packages/arc/src/operations.ts";
import type { HostSavedHealth } from "../../packages/arc/src/health/report-types.ts";
import type { Page, RecentTaskSession, Task, TaskSession } from "../../packages/arc/src/types.ts";

export interface HostArcImageRef {
    readonly name: string;
    readonly path: string;
}

export interface HostArcTask extends Task {
    images?: HostArcImageRef[];
}

export interface HostArcTaskSession extends TaskSession {
    title: string | null;
}

export interface HostArcRecentTaskSession extends RecentTaskSession {
    workspace: string | null;
}

export interface HostArcOperationResults extends Omit<ArcOperationResults, "list_task_sessions" | "get_recent_task_session" | "get_task" | "get_health"> {
    get_task: HostArcTask | null;
    get_health: HostSavedHealth;
    list_task_sessions: Page<HostArcTaskSession>;
    get_recent_task_session: HostArcRecentTaskSession | null;
}
