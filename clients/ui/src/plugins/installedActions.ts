import type { DesktopBridge, PluginActionAnswer } from "../protocol/bridge.ts";
import { doneSentence, reconnectAndReport, type ShowReport } from "./report.ts";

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
    onChanged: () => void,
): Promise<void> {
    const result = await change.catch(() => ({ ok: false as const, reason: "Vera could not change that plugin." }));
    if (!result.ok) {
        show({ ok: false, message: result.reason });
        return;
    }
    onChanged();
    const { warning } = result;
    const said = warning === undefined ? done : `${done} ${warning.replace(/\.*$/, ".")}`;
    // The running host still holds what the plugin registered before the change.
    await reconnectAndReport(bridge, said, show, warning !== undefined);
    onChanged();
}

export async function turnPlugin(
    bridge: DesktopBridge,
    plugin: InstalledPlugin,
    on: boolean,
    show: ShowReport,
    onChanged: () => void,
): Promise<void> {
    const done = doneSentence(on ? "turnedOn" : "turnedOff", plugin.name);
    await changeThenReconnect(bridge, bridge.setPluginEnabled(plugin.id, on), done, show, onChanged);
}

export async function removeInstalledPlugin(
    bridge: DesktopBridge,
    plugin: InstalledPlugin,
    show: ShowReport,
    onChanged: () => void,
): Promise<void> {
    const done = doneSentence("removed", plugin.name);
    await changeThenReconnect(bridge, bridge.removePlugin(plugin.id), done, show, onChanged);
}
