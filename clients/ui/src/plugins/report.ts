import { useCallback, useEffect, useRef, useState } from "react";

import { showToast } from "../overlays/toasts.ts";
import type { DesktopBridge, IdleReconnectResult } from "../protocol/bridge.ts";

export interface PluginReport {
    readonly ok: boolean;
    readonly message: string;
    // Set on the message that ends a wait for the host to reconnect.
    readonly endsReconnect?: boolean;
}

export type PluginAction = "installed" | "turnedOn" | "turnedOff" | "removed" | "signedIn" | "signedOut";

export type ShowReport = (report: PluginReport) => void;

export function doneSentence(action: PluginAction, name: string): string {
    switch (action) {
        case "installed": return `Installed ${name}.`;
        case "turnedOn": return `${name} is on.`;
        case "turnedOff": return `${name} is off.`;
        case "removed": return `${name} is removed.`;
        case "signedIn": return `Signed in to ${name}.`;
        case "signedOut": return `Signed out of ${name}.`;
    }
}

export function waitingReport(done: string): PluginReport {
    return { ok: true, message: `${done} Vera reconnects when its running turns end.` };
}

// `warned` marks a change that succeeded with something left to tell the person.
export function reconnectedReport(done: string, result: IdleReconnectResult, warned = false): PluginReport {
    if (result.ok) return { ok: !warned, message: `${done} Vera reconnected.`, endsReconnect: true };
    const reason = result.reason.replace(/\.+$/, "");
    const message = `${done} Vera is still connected: ${reason}. Use Reconnect host (Ctrl+P).`;
    return { ok: false, message, endsReconnect: true };
}

// Restarts the host once no turn is running, saying so while it waits.
export async function reconnectAndReport(bridge: DesktopBridge, done: string, show: ShowReport, warned = false): Promise<boolean> {
    show(waitingReport(done));
    const result = await bridge.reconnectWhenIdle().catch((): IdleReconnectResult => ({ ok: false, reason: "the reconnect did not answer" }));
    show(reconnectedReport(done, result, warned));
    return result.ok;
}

// The page's one status line. `begin` clears it and returns the writer for one
// action, which goes quiet once a later action begins. A reconnect that ends
// after the page is gone is announced as a toast instead.
export function usePluginReport(): readonly [PluginReport | undefined, () => ShowReport] {
    const [report, setReport] = useState<PluginReport | undefined>(undefined);
    const latest = useRef(0);
    const onScreen = useRef(true);
    useEffect(() => {
        onScreen.current = true;
        return () => {
            onScreen.current = false;
        };
    }, []);
    const begin = useCallback((): ShowReport => {
        const action = ++latest.current;
        setReport(undefined);
        return (next) => {
            if (!onScreen.current) {
                if (next.endsReconnect) showToast(next.message, next.ok ? "success" : "warning");
                return;
            }
            if (action === latest.current) setReport(next);
        };
    }, []);
    return [report, begin];
}
