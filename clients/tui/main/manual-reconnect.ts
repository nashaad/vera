import { isHomeClient } from "../home-client.ts";
import { renderState } from "./render-state.ts";
import { beginHostReconnect } from "./focus-switch.ts";
import { appendTuiError } from "../state.ts";
import type { TuiRuntime } from "./runtime.ts";

// Manual reconnect confirms and replaces a wedge, and restarts a healthy host while still
// connected. While disconnected it only attaches. The automatic retry after a drop does neither.
export function runManualReconnect(
    rt: TuiRuntime,
    options: { readonly clearComposer?: boolean } = {},
): void {
    if (rt.sessionSwitchPending) {
        renderState(rt);
        return;
    }
    if (isHomeClient(rt.client)
        ? rt.dependencies.reconnectHome === undefined
        : rt.dependencies.reconnectSession === undefined || rt.client.agentId === undefined) {
        rt.state = appendTuiError(rt.state, "Reconnecting this session is unavailable");
        renderState(rt);
        return;
    }
    beginHostReconnect(rt, {
        clearComposer: options.clearComposer !== false,
        manual: true,
    });
}
