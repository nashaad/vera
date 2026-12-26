import { useCallback, useEffect, useRef, useState } from "react";

import { dismissToast, showToast } from "../overlays/toasts.ts";
import type { DesktopBridge, IdleReconnectResult } from "../protocol/bridge.ts";
import { announcePluginsChanged, usePluginsChanged } from "./changes.ts";
import { duringOwnReconnect } from "./ownReconnect.ts";

export interface PluginReport {
    readonly ok: boolean;
    readonly message: string;
    // Set while the host has still to reconnect.
    readonly waiting?: boolean;
    // Set on the message that ends a wait, for the browser or the host.
    readonly endsWait?: boolean;
    // The name of the item the message is about.
    readonly about?: string;
}

export type PluginAction = "installed" | "turnedOn" | "turnedOff" | "removed" | "signedIn" | "signedOut";

export type ShowReport = (report: PluginReport) => void;

export function reportAbout(show: ShowReport, about: string): ShowReport {
    return (report) => show({ ...report, about });
}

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
    return { ok: true, message: `${done} Vera reconnects once running chats finish.`, waiting: true };
}

// `warned` marks a change that succeeded with something left to tell the person.
export function reconnectedReport(done: string, result: IdleReconnectResult, warned = false): PluginReport {
    if (result.ok) return { ok: !warned, message: `${done} Vera reconnected.`, endsWait: true };
    const reason = `${result.reason.replace(/\.+$/, "")}.`;
    // A host that restarted but did not answer in time is no longer the connected one.
    const state = result.restarted ? reason : `Vera is still connected: ${reason}`;
    return { ok: false, message: `${done} ${state} Use Reconnect host (Ctrl+P).`, endsWait: true };
}

// Restarts the host once no turn is running, saying so while it waits.
export async function reconnectAndReport(bridge: DesktopBridge, done: string, show: ShowReport, warned = false): Promise<boolean> {
    show(waitingReport(done));
    const result = await duringOwnReconnect(() => bridge.reconnectWhenIdle()).catch((): IdleReconnectResult => ({ ok: false, restarted: false, reason: "the reconnect did not answer" }));
    show(reconnectedReport(done, result, warned));
    announcePluginsChanged();
    return result.ok;
}

export interface PagePluginReport {
    readonly report: PluginReport | undefined;
    // Clears the line and returns the writer for one action, which goes quiet once a later action begins.
    // `keep` is for an action the person must hear the end of, even after a later one began.
    readonly begin: (keep?: boolean) => ShowReport;
    // Tells every mounted page that this one changed a plugin.
    readonly changed: () => void;
}

// The page's one status line. It is dropped when another page changes a plugin.
// A wait that ends while the line cannot show it is also announced as a toast.
export function usePluginReport(visible: boolean): PagePluginReport {
    const [report, setReport] = useState<PluginReport | undefined>(undefined);
    const [page] = useState(() => ({}));
    const latest = useRef(0);
    const onScreen = useRef(visible);
    useEffect(() => {
        onScreen.current = visible;
        return () => {
            onScreen.current = false;
        };
    }, [visible]);
    usePluginsChanged(useCallback((source) => {
        if (source === undefined || source === page) return;
        setReport((current) => current?.waiting ? current : undefined);
    }, [page]));
    const begin = useCallback((keep = false): ShowReport => {
        const action = ++latest.current;
        setReport(undefined);
        return (next) => {
            const current = action === latest.current;
            const unseen = !onScreen.current || (keep && !current);
            if (next.endsWait && unseen) showToast(next.message, next.ok ? "success" : "warning", next.about);
            if (current) setReport(next);
        };
    }, []);
    const changed = useCallback(() => announcePluginsChanged(page), [page]);
    return { report, begin, changed };
}

// For a page that says each outcome in a toast rather than on a line of its own.
export function useToastReports(): Pick<PagePluginReport, "begin" | "changed"> {
    const [page] = useState(() => ({}));
    const begin = useCallback((): ShowReport => {
        let shown: number | undefined;
        return (next) => {
            if (shown !== undefined) dismissToast(shown);
            shown = showToast(next.message, next.ok ? "success" : "warning", next.about);
        };
    }, []);
    const changed = useCallback(() => announcePluginsChanged(page), [page]);
    return { begin, changed };
}
