import type { DesktopBridge, InstallChooserSource, PluginInstallChoice, PluginInstallPreviewResult } from "../protocol/bridge.ts";
import type { ExtensionPreviewResult } from "../protocol/extensions.ts";

export interface InstallChooser {
    // Opens the one picker. A cancelled picker shows nothing.
    readonly choose: (from: InstallChooserSource) => void;
}

// The install state of the plugin sheet and of the extension preview, as returned by usePluginInstall and useDesktopExtensions.
export interface InstallChooserTargets {
    readonly plugin: { readonly show: (result: PluginInstallPreviewResult) => void };
    readonly extension: { readonly show: (result: ExtensionPreviewResult) => void };
}

const PLUGIN_UNREAD = "Vera could not read that plugin folder.";

function route(answer: PluginInstallChoice, targets: InstallChooserTargets): void {
    if (answer.kind === "plugin") targets.plugin.show(answer);
    else if (answer.kind === "extension") targets.extension.show(answer);
}

export function useInstallChooser(bridge: DesktopBridge | undefined, targets: InstallChooserTargets): InstallChooser {
    return {
        choose: (from) => {
            if (bridge === undefined) return;
            void bridge.choosePluginToInstall(from).then(
                (answer) => route(answer, targets),
                () => targets.plugin.show({ ok: false, reason: PLUGIN_UNREAD }),
            );
        },
    };
}
