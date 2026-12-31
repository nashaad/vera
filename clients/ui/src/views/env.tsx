import { createContext, useContext } from "react";

import type { UiState } from "../state/connection.ts";
import type { OutputLog } from "../state/outputLog.ts";
import type { AgentListFacts, ListAgentsOptions, WorkRowFacts } from "../protocol/client.ts";
import type { BackgroundTaskRequest, BackgroundTaskResponse } from "../protocol/backgroundTaskFacts.ts";

export interface ViewEnvironment {
    readonly connection: UiState;
    readonly log: OutputLog;
    // Reads the session list now rather than at the next poll.
    readonly refreshSessions: () => void;
    readonly refreshApprovalDefault?: () => void;
    readonly showMoreSessions: (onNoPage?: () => void) => void;
    readonly listAgents: (options?: ListAgentsOptions) => Promise<AgentListFacts>;
    readonly getWorkRows: (ids: readonly string[], signal?: AbortSignal) => Promise<{ readonly sessions: Readonly<Record<string, WorkRowFacts>> }>;
    readonly backgroundCommands?: (request: BackgroundTaskRequest) => Promise<BackgroundTaskResponse>;
}

export const ViewEnvContext = createContext<ViewEnvironment | undefined>(undefined);

export function useViewEnvironment(): ViewEnvironment {
    const environment = useContext(ViewEnvContext);
    if (environment === undefined) throw new Error("A view needs a ViewEnvContext.");
    return environment;
}

// What a view is told about itself: whether it is showing, never where it sits.
export interface ViewProps {
    readonly visible: boolean;
}
