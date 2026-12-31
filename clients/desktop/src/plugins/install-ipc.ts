import { dialog, ipcMain, type BrowserWindow, type WebContents } from "electron";

import type { PluginInstallChoice } from "../../../ui/src/protocol/bridge.ts";
import { CHANNELS } from "../channels.ts";
import type { ExtensionService } from "../extensions/service.ts";
import type { InstallSources } from "../plugin-install-sources.ts";
import { chooseInstall } from "./install-choose.ts";
import { previewPluginFolder, type FolderPreviewWiring } from "./install-preview-folder.ts";
import type { PluginInstallTask, PluginInstallTaskReply } from "../plugin-install/task-protocol.ts";

export interface PluginInstallWiring {
    readonly window: () => BrowserWindow | undefined;
    readonly fromWindow: (event: { readonly sender: WebContents }) => boolean;
    readonly run: (task: PluginInstallTask) => Promise<PluginInstallTaskReply>;
    readonly sources: InstallSources;
    readonly extensions: ExtensionService;
}

const NOT_THE_WINDOW = "That window cannot install plugins.";

// The picker lives here, in the main process; the renderer only says which kind of package it wants.
export function registerPluginInstallHandlers({ window, fromWindow, run, sources, extensions }: PluginInstallWiring): void {
    const folders: FolderPreviewWiring = { run, sources };
    ipcMain.handle(CHANNELS.choosePluginToInstall, async (event, from: unknown): Promise<PluginInstallChoice> => {
        const parent = window();
        if (!fromWindow(event) || parent === undefined) return { kind: "plugin", ok: false, reason: NOT_THE_WINDOW };
        return chooseInstall(from, {
            platform: process.platform,
            pick: (options) => dialog.showOpenDialog(parent, options),
            previewFolder: (source) => previewPluginFolder(folders, source),
            previewFile: (path) => extensions.preview(path),
        });
    });
    ipcMain.handle(CHANNELS.pluginsNeedingSignIn, async (event): Promise<readonly string[]> => {
        if (!fromWindow(event)) return [];
        try {
            const reply = await run({ kind: "needs-sign-in" });
            return reply.ok && reply.names !== undefined ? reply.names : [];
        } catch {
            return [];
        }
    });
}
