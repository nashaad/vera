import { useState } from "react";

import type { DesktopBridge, PluginInstallPreviewResult } from "../protocol/bridge.ts";
import type { PluginInstallPreview } from "../protocol/plugin-install.ts";
import { listingNeedsSignIn, type PluginListing } from "./catalog.ts";
import { pluginRestartNotes } from "./PluginInstallPreview.tsx";
import { doneSentence, reconnectAndReport, reportAbout, type ShowReport } from "./report.ts";
import { signInHint } from "./signInHint.ts";
import { itemName } from "./itemNames.ts";

export interface PluginInstallSheet {
    readonly token: string;
    readonly preview: PluginInstallPreview;
    // The catalog listing being installed; undefined for a folder the person chose.
    readonly listing: PluginListing | undefined;
    // A sign-in step follows the install, so the host is left running until then.
    readonly signIn: boolean;
}

export interface PluginInstall {
    readonly sheet: PluginInstallSheet | undefined;
    readonly refusal: string | undefined;
    readonly busy: boolean;
    // No listing asks the person to choose a folder.
    readonly open: (listing?: PluginListing) => void;
    // Shows a preview chosen elsewhere, such as from the install picker; a folder the person chose has no listing.
    readonly show: (result: PluginInstallPreviewResult) => void;
    readonly confirm: () => void;
    readonly cancel: () => void;
    readonly dismissRefusal: () => void;
}

async function needsSignInStep(bridge: DesktopBridge, listing: PluginListing | undefined): Promise<boolean> {
    if (listing === undefined || !listingNeedsSignIn(listing)) return false;
    const server = listing.mcp[0]?.name ?? listing.id;
    const login = await bridge.readMcpLogin(server).catch(() => undefined);
    return login?.signedIn !== true;
}

function oauthServers(preview: PluginInstallPreview): string[] {
    return preview.mcp.servers
        .filter((server) => server.transport === "http" && server.auth === "oauth")
        .map((server) => server.name);
}

async function finishInstall(
    bridge: DesktopBridge,
    sheet: PluginInstallSheet,
    preview: PluginInstallPreview,
    report: ShowReport,
): Promise<void> {
    const name = itemName(sheet.listing?.name ?? preview.name);
    const show = reportAbout(report, name);
    const desktopNotes = pluginRestartNotes({ ...preview, needs_host_restart: false });
    const done = [doneSentence("installed", name), ...desktopNotes].join(" ");
    if (sheet.signIn) {
        show({ ok: true, message: `${done} Sign in to ${name} to finish setup.` });
        return;
    }
    // A listed plugin without a sign-in step is already signed in, or needs none.
    const hint = sheet.listing === undefined ? await signInHint(bridge, name, oauthServers(preview)) : "";
    if (preview.needs_host_restart) {
        await reconnectAndReport(bridge, `${done}${hint}`, show);
    } else {
        show({ ok: true, message: `${done}${hint}` });
    }
}

async function accept(
    bridge: DesktopBridge,
    result: PluginInstallPreviewResult,
    listing: PluginListing | undefined,
    setSheet: (sheet: PluginInstallSheet) => void,
    setRefusal: (reason: string) => void,
): Promise<void> {
    if (result.ok) {
        const signIn = await needsSignInStep(bridge, listing);
        setSheet({ token: result.token, preview: result.preview, listing, signIn });
    } else if ("reason" in result) {
        setRefusal(result.reason);
    }
}

export function usePluginInstall(
    bridge: DesktopBridge | undefined,
    beginReport: () => ShowReport,
    changed: () => void,
): PluginInstall {
    const [sheet, setSheet] = useState<PluginInstallSheet | undefined>(undefined);
    const [refusal, setRefusal] = useState<string | undefined>(undefined);
    const [busy, setBusy] = useState(false);

    async function open(listing?: PluginListing): Promise<void> {
        if (bridge === undefined || busy) return;
        setBusy(true);
        setRefusal(undefined);
        beginReport();
        try {
            await accept(bridge, await bridge.previewPluginInstall(listing?.id), listing, setSheet, setRefusal);
        } catch {
            setRefusal(listing === undefined ? "Vera could not read that plugin folder." : `Vera could not read the ${itemName(listing.name)} package.`);
        } finally {
            setBusy(false);
        }
    }

    async function confirm(): Promise<void> {
        if (bridge === undefined || sheet === undefined || busy) return;
        setBusy(true);
        const show = beginReport();
        const result = await bridge.installPlugin(sheet.token)
            .catch(() => ({ ok: false as const, reason: "Vera could not install that plugin." }));
        setSheet(undefined);
        setBusy(false);
        if (!result.ok) {
            show({ ok: false, message: result.reason });
            return;
        }
        changed();
        await finishInstall(bridge, sheet, result.result.preview, show);
    }

    return {
        sheet,
        refusal,
        busy,
        open: (listing) => { void open(listing); },
        confirm: () => { void confirm(); },
        show: (result) => {
            if (bridge === undefined) return;
            setRefusal(undefined);
            void accept(bridge, result, undefined, setSheet, setRefusal);
        },
        cancel: () => setSheet(undefined),
        dismissRefusal: () => setRefusal(undefined),
    };
}
