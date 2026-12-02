import { ClockIcon } from "../components/Icons.tsx";
import { useViewEnvironment } from "../views/env.tsx";
import type { ActiveSession } from "./activeSession.ts";
import { runningChildCount } from "./subagents.ts";

export interface SubagentsIndicatorProps {
    readonly session: ActiveSession;
    readonly onOpen: () => void;
}

export function SubagentsIndicator({ session, onOpen }: SubagentsIndicatorProps) {
    const { connection } = useViewEnvironment();
    const count = runningChildCount(connection.sessionRows ?? [], session.agentId, session.watch.background);
    if (count === 0) return null;
    return (
        <button
            type="button"
            className="tasks-pill"
            title="Subagents"
            aria-label={`${count} ${count === 1 ? "subagent" : "subagents"} running`}
            onClick={onOpen}
        >
            <ClockIcon className="tasks-pill-icon" />
            <span className="tasks-pill-count">{count}</span>
        </button>
    );
}
