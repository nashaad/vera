import { useEffect, useState } from "react";

import { showToast } from "../overlays/toasts.ts";
import type { DesktopBridge, McpLoginState } from "../protocol/bridge.ts";
import { isSignInOpen, openSignIn, useSignInOpen } from "./openSignIns.ts";
import { doneSentence, reconnectAndReport, reportAbout, type ShowReport } from "./report.ts";

// The MCP server a sign-in is for.
export interface SignInTarget {
    readonly server: string;
    // The name the person reads.
    readonly name: string;
    // False when nothing needs a sign-in, so none is read.
    readonly needed: boolean;
}

export interface PluginSignIn {
    readonly needed: boolean;
    // Undefined until the stored sign-in has been read.
    readonly login: McpLoginState | undefined;
    readonly signingIn: boolean;
    readonly signingOut: boolean;
    readonly signIn: () => void;
    readonly cancel: () => void;
    readonly signOut: () => void;
}

/**
 * Waits for the sign-in check to name a state. The host restarts in the
 * background, so the first probes can still see the old answer.
 */
async function waitForConnection(bridge: DesktopBridge, server: string): Promise<McpLoginState | undefined> {
    const deadline = Date.now() + 10_000;
    let last: McpLoginState | undefined;
    while (Date.now() < deadline) {
        last = await bridge.readMcpLogin(server).catch(() => undefined);
        if (last?.status !== undefined) return last;
        await new Promise((resolve) => setTimeout(resolve, 500));
    }
    return last;
}

function toastConnection(name: string, checked: McpLoginState | undefined): void {
    switch (checked?.status) {
        // The report already says it.
        case "ok": return;
        case "expired": showToast(`${name} rejected the saved sign-in. Sign in again.`, "warning"); return;
        case "unreachable": showToast(`${name} is signed in, but ${name} could not be reached.`, "warning"); return;
        case "renewing": showToast(`${name} sign-in expired; Vera renews it when it next uses ${name}.`, "warning"); return;
        default: showToast(`${name} is still connecting. Check it again in Plugins.`, "warning");
    }
}

function signedOutSentence(name: string, revoked: boolean): string {
    const done = doneSentence("signedOut", name);
    return revoked
        ? `${done} Vera revoked the sign-in at ${name}.`
        : `${done} Vera deleted the saved token. ${name} keeps it valid until it expires; revoke Vera in ${name} to end it sooner.`;
}

// Signs in to one server in the browser, then reconnects the host and checks the sign-in took.
export async function runSignIn(
    bridge: DesktopBridge,
    { server, name }: Pick<SignInTarget, "server" | "name">,
    beginReport: (keep?: boolean) => ShowReport,
    changed: () => void,
    onLogin: (login: McpLoginState) => void = () => undefined,
): Promise<void> {
    if (isSignInOpen(server)) return;
    const endWait = openSignIn(server);
    const show = reportAbout(beginReport(true), name);
    const result = await bridge.mcpLogin(server)
        .catch(() => ({ ok: false as const, reason: `${name} sign-in failed.` }));
    // A plugin being turned off or removed ended it, and reports that itself.
    if (endWait()) return;
    if (!result.ok) {
        const cancelled = result.reason === "login cancelled";
        show({ ok: cancelled, message: cancelled ? "Sign-in cancelled." : result.reason, endsWait: true });
        return;
    }
    onLogin({ signedIn: true });
    changed();
    if (!await reconnectAndReport(bridge, doneSentence("signedIn", name), show)) return;
    const checked = await waitForConnection(bridge, server);
    if (checked !== undefined) onLogin(checked);
    toastConnection(name, checked);
}

// The sign-in a plugin still wants: its first server without a usable one.
export async function signInPlugin(
    bridge: DesktopBridge,
    plugin: { readonly id: string; readonly name: string },
    beginReport: (keep?: boolean) => ShowReport,
    changed: () => void,
): Promise<void> {
    const state = await bridge.readPluginState(plugin.id).catch(() => undefined);
    const servers = state?.ok === true ? state.record?.sign_in_servers ?? [] : [];
    const logins = await Promise.all(servers.map((server) => bridge.readMcpLogin(server).catch(() => undefined)));
    const server = servers.find((_, index) => logins[index]?.signedIn !== true || logins[index]?.status === "expired") ?? servers[0];
    if (server === undefined) {
        beginReport()({ ok: false, message: `Vera could not start the sign-in for ${plugin.name}.` });
        return;
    }
    if (isSignInOpen(server)) return;
    showToast(`Finish signing in to ${plugin.name} in your browser.`, "info", plugin.name);
    await runSignIn(bridge, { server, name: plugin.name }, beginReport, changed);
}

// `revision` changes when the sign-in should be read again.
export function usePluginSignIn(
    bridge: DesktopBridge | undefined,
    { server, name, needed }: SignInTarget,
    revision: number,
    beginReport: (keep?: boolean) => ShowReport,
    changed: () => void,
): PluginSignIn {
    const [login, setLogin] = useState<McpLoginState | undefined>(undefined);
    const signingIn = useSignInOpen(server);
    const [signingOut, setSigningOut] = useState(false);

    useEffect(() => {
        if (bridge === undefined || !needed) return undefined;
        let live = true;
        bridge.readMcpLogin(server).then(
            (result) => { if (live) setLogin(result); },
            () => { if (live) setLogin({ signedIn: false }); },
        );
        return () => {
            live = false;
        };
    }, [bridge, needed, server, revision]);

    async function signOut(): Promise<void> {
        if (bridge === undefined || signingOut) return;
        setSigningOut(true);
        const show = reportAbout(beginReport(), name);
        const result = await bridge.mcpSignOut(server)
            .catch(() => ({ ok: false as const, reason: `Vera could not sign out of ${name}.` }));
        setSigningOut(false);
        if (!result.ok) {
            show({ ok: false, message: result.reason, endsWait: true });
            return;
        }
        setLogin({ signedIn: false });
        changed();
        // The running host keeps its client and tools until it restarts.
        await reconnectAndReport(bridge, signedOutSentence(name, result.revoked === true), show);
    }

    return {
        needed,
        login,
        signingIn,
        signingOut,
        signIn: () => {
            if (bridge !== undefined) void runSignIn(bridge, { server, name }, beginReport, changed, setLogin);
        },
        cancel: () => bridge?.mcpLoginCancel(),
        signOut: () => { void signOut(); },
    };
}
