import { freshRequestId } from "../composer/requests.ts";
import type { DesktopBridge } from "../protocol/bridge.ts";
import { getModelSettingsCommand } from "./commands.ts";
import { parseModelSettings } from "./settings.ts";

const RELOAD_TIMEOUT_MS = 15_000;

export function reloadSessionCatalog(
    bridge: Pick<DesktopBridge, "onEvent">,
    agentId: string,
    send: (line: string) => void,
    signal: AbortSignal,
    timeoutMs = RELOAD_TIMEOUT_MS,
): Promise<void> {
    return new Promise((resolve, reject) => {
        if (signal.aborted) {
            reject(new Error("cancelled"));
            return;
        }
        const requestId = freshRequestId("models");
        let off: (() => void) | undefined;
        let timer: ReturnType<typeof setTimeout> | undefined;
        let settled = false;
        const finish = (ok: boolean): void => {
            if (settled) return;
            settled = true;
            off?.();
            if (timer !== undefined) clearTimeout(timer);
            signal.removeEventListener("abort", cancel);
            if (ok) resolve();
            else reject(new Error("reload failed"));
        };
        const cancel = (): void => finish(false);
        try {
            off = bridge.onEvent((event) => {
                if (event.type === "disconnected" || event.type === "failed") {
                    finish(false);
                } else if (event.type === "session_frame" && event.agentId === agentId) {
                    try {
                        const value: unknown = JSON.parse(event.text);
                        if (typeof value !== "object" || value === null) return;
                        const reply = value as Record<string, unknown>;
                        if (reply.requestId !== requestId) return;
                        if (reply.type === "model_settings" && parseModelSettings(reply.settings) !== undefined) finish(true);
                        else if (reply.type === "model_settings_rejected") finish(false);
                    } catch {
                        return;
                    }
                }
            });
            if (settled) { off(); return; }
            signal.addEventListener("abort", cancel, { once: true });
            timer = setTimeout(cancel, timeoutMs);
            send(getModelSettingsCommand(requestId));
        } catch {
            finish(false);
        }
    });
}
