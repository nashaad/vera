import {
    quitBackgroundCommandSummary,
    shouldConfirmQuit,
} from "../background-command-count.ts";
import { startTuiQuitConfirmPicker } from "../settings-picker-starters.ts";
import { focusedAgentClient } from "./agents-dials.ts";
import type { TuiRuntime } from "./runtime.ts";
import { renderState } from "../main.ts";

export function quitConfirmIsOpen(rt: TuiRuntime): boolean {
    return rt.sessionCloseConfirm?.quitConfirm === true;
}

export function finishQuitConfirmation(rt: TuiRuntime, keepRunning: boolean): void {
    rt.sessionCloseConfirm = undefined;
    rt.keepRunningOnExit = keepRunning;
    rt.renderer.destroy();
}

export async function beginQuitConfirmation(rt: TuiRuntime): Promise<void> {
    if (rt.shuttingDown || rt.sessionCloseConfirm?.quitConfirm === true) return;

    const main = rt.client;
    const current = focusedAgentClient(rt);
    const sidebar = rt.hostedSidebar.pane?.client;
    const attachments = rt.hostedSidebar.attachments.map((item) => item.pane.client);
    const others = [main, ...attachments].filter((client) => client !== current);
    const summary = await quitBackgroundCommandSummary(
        rt.dependencies.listSessionPage,
        current,
        others[0],
        others.slice(1),
    );

    const now = rt.hostedSidebar.attachments;
    if (rt.shuttingDown || rt.sessionCloseConfirm !== undefined
        || rt.client !== main
        || focusedAgentClient(rt) !== current
        || rt.hostedSidebar.pane?.client !== sidebar
        || now.length !== attachments.length
        || now.some((item, index) => item.pane.client !== attachments[index])) return;
    if (!shouldConfirmQuit(summary.total)) {
        if (summary.unknown) rt.keepRunningOnExit = true;
        rt.renderer.destroy();
        return;
    }
    rt.sessionCloseConfirm = startTuiQuitConfirmPicker(summary.message);
    renderState(rt);
}
