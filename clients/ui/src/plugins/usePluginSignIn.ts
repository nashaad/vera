import { useEffect, useState } from "react";

import { showToast } from "../overlays/toasts.ts";
import type { DesktopBridge, McpLoginState } from "../protocol/bridge.ts";
import { listingNeedsSignIn, type PluginListing } from "./catalog.ts";
import { doneSentence, reconnectAndReport, type ShowReport } from "./report.ts";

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
        case "ok": showToast(`Connected to ${name}.`, "success"); return;
        case "expired": showToast(`${name} rejected the saved sign-in. Sign in again.`, "warning"); return;
        case "unreachable": showToast(`${name} is signed in, but ${name} could not be reached.`, "warning"); return;
        case "renewing": showToast(`${name} sign-in expired; Vera renews it when it next uses ${name}.`, "warning"); return;
        default: showToast(`${name} is still connecting. Check the plugin page.`, "warning");
    }
}

function signedOutSentence(name: string, revoked: boolean): string {
    const done = doneSentence("signedOut", name);
    return revoked
        ? `${done} Vera revoked the sign-in at ${name}.`
        : `${done} Vera deleted the saved token. ${name} keeps it valid until it expires; revoke Vera in ${name} to end it sooner.`;
}

// `revision` changes when the sign-in should be read again.
export function usePluginSignIn(
    bridge: DesktopBridge | undefined,
    listing: PluginListing,
    revision: number,
    beginReport: () => ShowReport,
    changed: () => void,
): PluginSignIn {
    const needed = listingNeedsSignIn(listing);
    const server = listing.mcp[0]?.name ?? listing.id;
    const name = listing.name;
    const [login, setLogin] = useState<McpLoginState | undefined>(undefined);
    const [signingIn, setSigningIn] = useState(false);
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

    async function signIn(): Promise<void> {
        if (bridge === undefined || signingIn) return;
        setSigningIn(true);
        const show = beginReport();
        const result = await bridge.mcpLogin(server)
            .catch(() => ({ ok: false as const, reason: `${name} sign-in failed.` }));
        setSigningIn(false);
        if (!result.ok) {
            const cancelled = result.reason === "login cancelled";
            show({ ok: cancelled, message: cancelled ? "Sign-in cancelled." : result.reason });
            return;
        }
        setLogin({ signedIn: true });
        changed();
        if (!await reconnectAndReport(bridge, doneSentence("signedIn", name), show)) return;
        const checked = await waitForConnection(bridge, server);
        if (checked !== undefined) setLogin(checked);
        toastConnection(name, checked);
    }

    async function signOut(): Promise<void> {
        if (bridge === undefined || signingOut) return;
        setSigningOut(true);
        const show = beginReport();
        const result = await bridge.mcpSignOut(server)
            .catch(() => ({ ok: false as const, reason: `Vera could not sign out of ${name}.` }));
        setSigningOut(false);
        if (!result.ok) {
            show({ ok: false, message: result.reason });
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
        signIn: () => { void signIn(); },
        cancel: () => bridge?.mcpLoginCancel(),
        signOut: () => { void signOut(); },
    };
}
