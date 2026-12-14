import type {
    AgentUpdate,
    UiRequestUpdate,
} from "../../src/engine/protocol.ts";
import type { BackgroundAgentsSnapshot } from "../../src/host/background-agents.ts";
import {
    appendTuiThought,
    applyAgentUpdate,
    createTuiState,
    dropTuiThinking,
    setEarlierHistoryStatus,
    type TuiState,
} from "./state.ts";
import { createHistoryPaging, resetHistoryPagingState } from "./history-paging-state.ts";
import { applyTuiUiRequestUpdate } from "./ui-request-queue.ts";

export class TuiAgentPaneState {
    state: TuiState = createTuiState();
    readonly historyPaging = createHistoryPaging(false);
    pendingUiRequest: UiRequestUpdate | undefined;
    readonly queuedUiRequests: UiRequestUpdate[] = [];
    backgroundAgents: BackgroundAgentsSnapshot | undefined;
    workingSince: number | undefined;
    phaseSince: number | undefined;
    // Restarts each time a request goes out; the strip reads it, thought timing does not.
    quietSince: number | undefined;
    activity = "thinking";
    // True once reasoning tokens arrive; until then a short "thinking" phase means waiting on the model.
    reasoning = false;
    abortRequested = false;

    apply(update: AgentUpdate, now: number = performance.now()): void {
        if (update.type === "history") {
            resetHistoryPagingState(this.historyPaging, true);
            this.state = setEarlierHistoryStatus(this.state, undefined);
        }
        this.observeActivity(update, now);
        this.pendingUiRequest = applyTuiUiRequestUpdate(
            this.pendingUiRequest,
            this.queuedUiRequests,
            update,
        );
        this.state = applyAgentUpdate(this.state, update);
        if (
            update.type === "compaction"
            && update.phase === "finished"
            && update.outcome !== "busy"
            && update.stoppedWithTurn !== true
        ) {
            this.abortRequested = false;
        }
        if (
            update.type === "turn_finished"
            || update.type === "agent_failed"
            || (update.type === "status" && update.state === "idle")
            // On the wire, user_prompt is turn_started. That follow-up is a new abort target; the latch must not still name the stopped turn.
            || update.type === "user_prompt"
        ) {
            this.abortRequested = false;
        }
    }

    setBackgroundAgents(agents: BackgroundAgentsSnapshot): void {
        this.backgroundAgents = {
            running: agents.running,
            children: [...agents.children],
            has_parent: agents.has_parent,
        };
    }

    elapsedWorkingTime(now: number = performance.now()): string {
        if (this.workingSince === undefined) {
            return "0s";
        }
        const elapsedSeconds = Math.max(
            0,
            Math.floor((now - this.workingSince) / 1_000),
        );
        const minutes = Math.floor(elapsedSeconds / 60);
        const seconds = elapsedSeconds % 60;
        return minutes === 0
            ? `${seconds}s`
            : `${minutes}m${String(seconds).padStart(2, "0")}s`;
    }

    private observeActivity(update: AgentUpdate, now: number): void {
        if (update.type === "status" && update.state === "working") {
            // Only a delivery turn sends this; the previous turn's start can still be set.
            this.workingSince = now;
            this.phaseSince = now;
            this.quietSince = now;
            this.activity = "thinking";
        } else if (update.type === "status" && update.state === "waiting") {
            this.reasoning = false;
            this.workingSince ??= now;
            this.phaseSince = undefined;
            this.quietSince = undefined;
            this.activity = "waiting";
        } else if (update.type === "status" && update.state === "idle") {
            this.workingSince = undefined;
            this.phaseSince = undefined;
            this.quietSince = undefined;
            this.activity = "ready";
            this.reasoning = false;
        } else if (update.type === "model_activity") {
            this.workingSince ??= now;
            if (update.replacesPartialAttempt === true) {
                this.phaseSince = undefined;
            }
            this.quietSince = now;
            this.activity = `retrying ${update.model}`;
            this.reasoning = false;
        } else if (update.type === "user_prompt") {
            this.workingSince ??= now;
            this.phaseSince = now;
            this.quietSince = now;
            this.activity = "thinking";
            this.reasoning = false;
        } else if (update.type === "assistant_thinking") {
            this.workingSince ??= now;
            this.phaseSince ??= now;
            this.activity = "thinking";
            this.reasoning = true;
        } else if (update.type === "assistant_delta") {
            this.finishThoughtPhase(now);
            this.workingSince ??= now;
            this.activity = "responding";
            this.reasoning = false;
        } else if (update.type === "tool_started") {
            this.finishThoughtPhase(now);
            this.workingSince ??= now;
            this.activity = `running ${update.tool}`;
            this.reasoning = false;
        } else if (update.type === "tool_finished") {
            this.activity = "thinking";
            this.reasoning = false;
            this.phaseSince = now;
            this.quietSince = now;
        } else if (
            update.type === "turn_finished"
            || update.type === "agent_failed"
        ) {
            this.finishThoughtPhase(now);
        }
    }

    private finishThoughtPhase(now: number): void {
        if (this.activity !== "thinking" || this.phaseSince === undefined) {
            this.state = dropTuiThinking(this.state);
            return;
        }
        const seconds = Math.max(0, now - this.phaseSince) / 1_000;
        this.state = appendTuiThought(this.state, seconds);
        this.phaseSince = undefined;
    }
}
