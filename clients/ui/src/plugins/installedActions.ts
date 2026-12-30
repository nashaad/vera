import type { DesktopBridge, PluginActionAnswer } from "../protocol/bridge.ts";
import { reloadPins } from "../state/usePins.ts";
import { catalogListing } from "./catalog.ts";
import { isAnySignInOpen, stopSignIn } from "./openSignIns.ts";
import { doneSentence, reconnectAndReport, reportAbout, type ShowReport } from "./report.ts";
import { signInHint } from "./signInHint.ts";

// The changes the window can make to an installed plugin or extension.
export interface InstalledPluginActions {
    readonly off: boolean;
    readonly onToggle: () => void;
    readonly onRemove: () => void;
}

interface InstalledPlugin {
    // The registry name the change is made under.
    readonly id: string;
    // The name the person reads.
    readonly name: string;
}

async function changeThenReconnect(
    bridge: DesktopBridge,
    change: Promise<PluginActionAnswer>,
    done: string,
    show: ShowReport,
    changed: () => void,
    hint: () => Promise<string> = async () => "",
): Promise<void> {
    const result = await change.catch(() => ({ ok: false as const, reason: "Vera could not change that plugin." }));
    if (!result.ok) {
        show({ ok: false, message: result.reason });
        return;
    }
    changed();
    const { warning } = result;
    const warned = warning === undefined ? done : `${done} ${warning.replace(/\.*$/, ".")}`;
    const said = `${warned}${await hint()}`;
    // The running host still holds what the plugin registered before the change.
    await reconnectAndReport(bridge, said, show, warning !== undefined);
}

// A listed plugin is signed in from its own page, so only the others are sent to the sheet.
async function turnedOnHint(bridge: DesktopBridge, plugin: InstalledPlugin): Promise<string> {
    if (catalogListing(plugin.id) !== undefined) return "";
    const state = await bridge.readPluginState(plugin.id).catch(() => undefined);
    if (state?.ok !== true || state.record === null) return "";
    return signInHint(bridge, plugin.name, state.record.sign_in_servers);
}

// A sign-in left open would save a token for a plugin that is off or gone.
async function stopOwnSignIn(bridge: DesktopBridge, plugin: InstalledPlugin): Promise<void> {
    if (!isAnySignInOpen()) return;
    const state = await bridge.readPluginState(plugin.id).catch(() => undefined);
    const servers = state?.ok === true ? state.record?.sign_in_servers ?? [] : [];
    await stopSignIn(servers, () => bridge.mcpLoginCancel());
}

export async function turnPlugin(
    bridge: DesktopBridge,
    plugin: InstalledPlugin,
    on: boolean,
    show: ShowReport,
    changed: () => void,
): Promise<void> {
    const done = doneSentence(on ? "turnedOn" : "turnedOff", plugin.name);
    const hint = async (): Promise<string> => on ? turnedOnHint(bridge, plugin) : "";
    if (!on) await stopOwnSignIn(bridge, plugin);
    await changeThenReconnect(bridge, bridge.setPluginEnabled(plugin.id, on), done, reportAbout(show, plugin.name), changed, hint);
}

export async function removeInstalledPlugin(
    bridge: DesktopBridge,
    plugin: InstalledPlugin,
    show: ShowReport,
    changed: () => void,
): Promise<void> {
    const done = doneSentence("removed", plugin.name);
    await stopOwnSignIn(bridge, plugin);
    const removed = (): void => {
        reloadPins();
        changed();
    };
    await changeThenReconnect(bridge, bridge.removePlugin(plugin.id), done, reportAbout(show, plugin.name), removed);
}
