import type { TuiAgentClient } from "../agent-client.ts";
import { SESSION_SWITCH_TIMEOUT_MS } from "../main.ts";
import { appendTuiNotice } from "../state.ts";
import { automaticReconnectAllowed, showReconnectBootNotice } from "./focus-switch.ts";
import { createReconnectBoot } from "./reconnect-boot.ts";
import { ReconnectBudget } from "./reconnect-budget.ts";
import { renderState } from "./render-state.ts";
import type { TuiRuntime } from "./runtime.ts";

const HOST_LOST_REASON = "The resident host stopped while the worker kept running.";
const HOST_REPLACED_NOTICE =
    "Vera's host stopped unexpectedly and a new one has started. You can keep using this conversation.";

export function noteHostLost(rt: TuiRuntime): void {
    rt.hostLost = true;
    renderState(rt);
    startHostRecovery(rt);
}

export function noteHostRestored(rt: TuiRuntime): void {
    const unexpected = rt.hostLost === true && rt.plannedHostStop !== true;
    rt.hostLost = false;
    if (unexpected) rt.state = appendTuiNotice(rt.state, HOST_REPLACED_NOTICE);
    renderState(rt);
}

export function startHostRecovery(rt: TuiRuntime): void {
    const agentId = recoverableAgentId(rt);
    if (agentId === undefined) return;
    if (!(rt.hostReconnectBudget ??= new ReconnectBudget()).tryStart(agentId)) return;
    rt.hostRecoveryInFlight = true;
    rt.flightRecorder?.record({ type: "host_connection_lost", reason: HOST_LOST_REASON });
    void runHostRecovery(rt, rt.client, agentId);
}

function recoverableAgentId(rt: TuiRuntime): string | undefined {
    const client = rt.client;
    if (rt.shuttingDown || rt.hostRecoveryInFlight) return undefined;
    if (rt.dependencies.startMissingHost === undefined) return undefined;
    if (client.agentId === undefined || client.viewOnly === true || client.failed === true) return undefined;
    if (rt.connectionFailed || rt.sessionSwitchPending || rt.agentFailedThisAttachment) return undefined;
    if (rt.relaunching === true || !automaticReconnectAllowed(rt.plannedHostStop, rt.relaunching)) return undefined;
    return client.agentId;
}

async function runHostRecovery(rt: TuiRuntime, client: TuiAgentClient, agentId: string): Promise<void> {
    const boot = createReconnectBoot(rt, rt.dependencies.sessionSwitchTimeoutMs ?? SESSION_SWITCH_TIMEOUT_MS);
    try {
        const start = Promise.resolve().then(() =>
            rt.dependencies.startMissingHost!(agentId, { boot: boot.boot })
        );
        await boot.waitFor(start, () => undefined);
        if (rt.shuttingDown || rt.client !== client) return;
        showReconnectBootNotice(rt, boot.repairNotice(), false);
        rt.flightRecorder?.record({ type: "host_restart_outcome", outcome: "completed" });
    } catch (error) {
        // The session process reports the lost connection itself if no host comes back in time.
        if (rt.shuttingDown || rt.client !== client) return;
        rt.flightRecorder?.record({
            type: "host_restart_outcome",
            outcome: "failed",
            error: error instanceof Error ? error.message : String(error),
        });
    } finally {
        rt.hostRecoveryInFlight = false;
    }
}
